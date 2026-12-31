import { resolve } from "node:path";
import {
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { isViewportTUI, type TUI, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { applyPanelAppearance, dialogHasKeyboard } from "../joinery/controls.ts";
import { bindBottomFooter } from "./footer-bottom.ts";
import { monitorPointerAllowed } from "./monitor-dock.ts";
import { fullscreenViewportCovered } from "./compaction-animation.ts";
import type { registerMonitoring } from "./monitoring.ts";
import { readLanternSettings, type FooterRecipe, type UsageThresholds } from "./settings.ts";
import { paintFooter, type FooterHit } from "./footer-layout.ts";
import {
  FOOTER_INDICATOR_CLICK_EVENT,
  HEALTH_INDICATOR,
  type FooterIndicatorClick,
} from "../../src/shared/overlay-protocol.mjs";

/** Pi's Container forwards local press/release before its selection fallback.
 * Decline both so Pi still owns text selection. Only its ensuing click can
 * activate, and only if the local hold survived every observed repaint and
 * event. Layout churn that leaves no local geometry, input, or lifecycle
 * change cannot be detected here. */
function createFooterPointer(
  tui: TUI,
  dialogRevision: () => number,
  healthRevision: () => number | undefined,
  activate: (hit: FooterHit | undefined) => boolean,
) {
  // Pi's stable TUI reference forwards valueOf() to the concrete renderer.
  const environment = () => {
    const terminal = tui.terminal;
    return { renderer: tui.valueOf(), terminal, columns: terminal.columns, rows: terminal.rows };
  };
  const sameEnvironment = (a: ReturnType<typeof environment>, b: ReturnType<typeof environment>) =>
    a.renderer === b.renderer &&
    a.terminal === b.terminal &&
    a.columns === b.columns &&
    a.rows === b.rows;
  const hitAt = (hits: FooterHit[], x: number) =>
    hits.find((hit) => x >= hit.x && x < hit.x + hit.width);
  const revision = (hit?: FooterHit) =>
    (hit?.key && hit.key !== HEALTH_INDICATOR) || dialogHasKeyboard(tui)
      ? undefined
      : (hit?.key ? healthRevision : dialogRevision)();
  const sameHit = (a: FooterHit | undefined, b: FooterHit | undefined) =>
    a?.x === b?.x && a?.width === b?.width && a?.key === b?.key && a?.context === b?.context;
  let painted: (ReturnType<typeof environment> & { width: number; hits: FooterHit[] }) | undefined;
  // null is a cancelled press; structural hosts may still send its trailing click.
  let press:
    | (Pick<TuiMouseEvent, "x" | "screenX" | "screenY"> & {
        hit?: FooterHit;
        revision?: number;
        released: boolean;
      })
    | null
    | undefined;
  let retired = false;
  const invalidate = () => {
    if (press) press = null;
    painted = undefined;
  };
  return {
    invalidate,
    hasContext: () =>
      !!painted &&
      sameEnvironment(painted, environment()) &&
      painted.hits.some((hit) => hit.context),
    dispose() {
      retired = true;
      invalidate();
    },
    paint(width: number, hits: FooterHit[]) {
      if (retired) return;
      const next = { ...environment(), width, hits };
      if (
        press &&
        (!painted ||
          painted.width !== width ||
          !sameEnvironment(painted, next) ||
          press.revision !== revision(press.hit) ||
          !sameHit(press.hit, hitAt(hits, press.x)))
      )
        press = null;
      painted = next;
    },
    mouse(event: TuiMouseEvent) {
      if (retired) return undefined;
      const { x, y, screenX, screenY, width, button, type } = event;
      const current =
        painted &&
        sameEnvironment(painted, environment()) &&
        (width === undefined || width === painted.width) &&
        y === 0 &&
        Number.isInteger(x) &&
        x >= 0 &&
        x < painted.width
          ? painted
          : undefined;
      if (type === "press") {
        press = null;
        if (current && button === "left") {
          const hit = hitAt(current.hits, x);
          const start = revision(hit);
          // Check the press as well as activation. A popup can disappear between
          // them; don't run its visibility predicate from paint().
          if (start !== undefined && !monitorPointerAllowed(tui)) return;
          press = { x, screenX, screenY, hit, revision: start, released: false };
        }
        return undefined;
      }
      if (
        press &&
        (!current ||
          x !== press.x ||
          screenX !== press.screenX ||
          screenY !== press.screenY ||
          press.revision !== revision(press.hit) ||
          type === "drag")
      )
        press = null;
      if (type === "release") {
        if (press) {
          if (button === "left" && !press.released) press.released = true;
          else press = null;
        }
        return undefined;
      }
      if (type !== "click" || button !== "left") return undefined;
      // A Pi selection click (with screen coordinates) can be routed to a
      // new target at release. A direct local-only click is structural even
      // when a fixture uses Pi's compositor for the resulting overlay.
      const native = isViewportTUI(tui) && (screenX !== undefined || screenY !== undefined);
      const eligible = press !== null && (!native || press?.released === true);
      press = undefined;
      if (!eligible || !current) return undefined;
      return activate(hitAt(current.hits, x)) ? { handled: true } : undefined;
    },
  };
}

type Presentation = { footer: FooterRecipe | false | undefined; thresholds?: UsageThresholds };

/** Capture the footer recipe and apply the shared panel appearance before
 * mounting views. `/alehouse-stats footer` reads the files separately and must not
 * replace this session's choices. Invalid appearance leaves the current one. */
export function registerLanternSettings<T>(
  pi: ExtensionAPI,
  register: (get: () => Presentation | undefined) => T,
): T {
  let current: Presentation | undefined;
  let lastWarning: string | undefined;
  const onStart = (ctx: ExtensionContext) => {
    current = undefined;
    if (ctx.mode !== "tui" || !ctx.hasUI) return;
    let warning: string | undefined;
    let trusted: unknown;
    try {
      trusted = ctx.isProjectTrusted();
    } catch {
      // Some SDK hosts do not supply a trust decision. Do not guess or probe.
    }
    if (typeof trusted !== "boolean") {
      warning = "Cannot apply alehouse.yaml: Pi project trust is unavailable.";
    } else {
      try {
        // Pi resolves a relative PI_CODING_AGENT_DIR against the process cwd.
        const settings = readLanternSettings({
          agentDir: resolve(getAgentDir()),
          cwd: ctx.cwd,
          projectTrusted: trusted,
        });
        current = {
          footer: settings.footerWarning ? false : settings.footer,
          thresholds: settings.thresholds,
        };
        if (settings.appearance) applyPanelAppearance(settings.appearance);
        const reasons = [
          settings.footerWarning,
          settings.appearanceWarning,
          ...settings.warnings,
        ].filter(Boolean);
        if (reasons.length) warning = `Invalid alehouse.yaml: ${[...new Set(reasons)].join("; ")}`;
      } catch (error) {
        // Host accessors and filesystem errors can contain private text. Only
        // the decoder's numeric location is suitable to forward to a view.
        const at =
          error instanceof Error &&
          /^(user|workspace) settings at line \d+, column \d+(?=:)/.exec(error.message);
        warning = at
          ? `Invalid alehouse.yaml: ${at[0]}. Lantern will not mount a footer.`
          : "Cannot apply alehouse.yaml: check the user and trusted workspace settings paths.";
      }
    }
    // An unavailable envelope mounts no footer.
    current ??= { footer: false };
    if (warning && warning !== lastWarning) ctx.ui.notify(warning, "warning");
    lastWarning = warning;
  };
  const off: (() => void)[] = [];
  const dispose = () => {
    current = undefined;
    for (const unsubscribe of off.splice(0)) unsubscribe?.();
  };
  try {
    off.push(pi.on("session_start", (_event, ctx) => onStart(ctx)));
    off.push(pi.on("session_shutdown", dispose));
    return register(() => current);
  } catch (error) {
    dispose();
    throw error;
  }
}

/** Mount the user's footer recipe, if any. Another extension adds a value to
 * the row by publishing a Pi status, never through this mount. */
export function registerFooter(
  pi: ExtensionAPI,
  currentSession: ReturnType<typeof registerMonitoring>,
  settings: () => Presentation | undefined,
  dialogRevision: () => number = () => 0,
  healthRevision: () => number | undefined = dialogRevision,
): void {
  let retireFooter: ((restoreBuiltIn?: boolean) => void) | undefined;
  let displaced = false;

  const stopStart = pi.on("session_start", (_event, ctx) => {
    const session = currentSession();
    if (displaced || !session || ctx.mode !== "tui" || !ctx.hasUI) return;
    const snapshot = settings();
    const recipe = snapshot?.footer;
    // A same-runtime session start may change the recipe. Restore Pi's footer
    // only if this registration still owns the slot and no new row was selected.
    retireFooter?.(!recipe);
    if (!recipe || displaced) return;
    const parts = new Set([...recipe.left, ...recipe.right]);
    const sessionId = ctx.sessionManager.getSessionId();
    const fields = {
      cost: parts.has("cost"),
      model: parts.has("model"),
      context: parts.has("context"),
    };
    const location = parts.has("location");
    ctx.ui.setFooter((tui, theme, footerData) => {
      if (displaced || session !== currentSession()) return { render: () => [], invalidate() {} };
      retireFooter?.();
      const renderFooter = () => {
        if (current()) tui.requestRender();
      };
      let unsubscribe: (() => void) | undefined;
      let detachContext: (() => void) | undefined;
      const bottom = bindBottomFooter(tui);
      const pointer = createFooterPointer(tui, dialogRevision, healthRevision, (hit) => {
        if (hit?.context) {
          session.toggleContext();
          return true;
        }
        if (hit?.key !== undefined) {
          const click: FooterIndicatorClick = { key: hit.key, sessionId, handled: false };
          pi.events.emit(FOOTER_INDICATOR_CLICK_EVENT, click);
          if (click.handled || !current()) return true;
        }
        if (!fields.cost) return false;
        session.toggleCost();
        return true;
      });
      const current = () => retireFooter === dispose && currentSession() === session;
      const dispose = (restoreBuiltIn = false) => {
        if (retireFooter !== dispose) return;
        retireFooter = undefined;
        detachContext?.();
        pointer.dispose();
        try {
          bottom.dispose();
        } finally {
          unsubscribe?.();
        }
        if (restoreBuiltIn) ctx.ui.setFooter(undefined);
      };
      try {
        if (location) unsubscribe = footerData.onBranchChange(renderFooter);
      } catch (error) {
        bottom.dispose();
        throw error;
      }
      retireFooter = dispose;
      if (fields.context)
        detachContext = session.attachContextFooter({
          render: renderFooter,
          visible: () => pointer.hasContext() && !fullscreenViewportCovered(tui),
        });
      return {
        dispose() {
          // Pi disposed our live component: a different footer now owns the slot.
          if (retireFooter === dispose) displaced = true;
          dispose();
        },
        invalidate() {
          pointer.invalidate();
          if (current()) bottom.invalidate();
        },
        handleMouse: (event) => (current() ? pointer.mouse(event) : undefined),
        render(width) {
          if (!current()) return [];
          const frame = session.frame(fields);
          const paint = paintFooter(
            {
              ...frame,
              thresholds: snapshot.thresholds,
              width,
              theme,
              cwd: location ? ctx.cwd : "",
              home: location ? (process.env.HOME ?? process.env.USERPROFILE) : undefined,
              branch: location ? footerData.getGitBranch() : undefined,
              model: fields.model ? ctx.model : undefined,
              thinkingLevel: fields.model ? ctx.thinkingLevel : undefined,
              statuses: footerData.getExtensionStatuses(),
            },
            recipe,
          );
          pointer.paint(width, paint.hits);
          bottom.painted(paint.row);
          if (frame.progress && paint.hits.some((hit) => hit.context)) session.compactionPainted();
          return [paint.row];
        },
      };
    });
  });
  try {
    const stopShutdown = pi.on("session_shutdown", () => {
      try {
        retireFooter?.();
      } finally {
        stopStart?.();
        stopShutdown?.();
      }
    });
  } catch (error) {
    stopStart?.();
    throw error;
  }
}
