import type {
  ExtensionAPI,
  ExtensionContext,
  ResolvedCommand,
} from "@earendil-works/pi-coding-agent";
import { alehouseCommands } from "../../src/commands/entry.ts";
import { bindAgentTools, openPluginSession } from "../hearth/index.ts";
import { observeDisplay } from "./presentation/observe-display.ts";
import { createStewardRouter } from "./router.ts";
import { readStewardSessionOptions } from "./runtime/delegation-settings.ts";
import {
  offerSessionChoices,
  sessionHandoff,
  takeCarriedChoices,
} from "./runtime/session-handoff.ts";
import { bindSessionPreset, type SessionPreset } from "./runtime/session-preset.ts";
import { SessionRouting } from "./runtime/session-routing.ts";
import { delegationStatusJson, readDelegationSettingsReport } from "./runtime/settings-report.ts";
import { StewardSupervision, unfinishedWork } from "./supervision.ts";
import { cantTurnOff } from "./ui/delegation-layout.ts";

/** Alehouse's own plugins stay with the parent: a child neither delegates nor
 * draws Alehouse UI. */
const ALEHOUSE_PLUGINS = ["@pi-alehouse/steward", "@pi-alehouse/lantern"];

const delegationUsage = (command: string) =>
  `Usage: ${command} [on|off|<preset>|settings [--json]]\nWithout an argument, open the Delegation panel (fullscreen) or show the current choice. on shows the agent_* tools; off hides them and is refused while work is unfinished. A preset name routes new Agents of roles without a role preset through that preset. In the fullscreen panel, G reviews a user save and W reviews a trusted workspace save. settings shows saved values and paths to the configuration guide and schema (--json prints machine-readable status).`;

const settingsUsage = (command: string) =>
  `Usage: ${command} settings [--json]\nInspect saved delegation settings and locate the configuration guide, JSON Schema and user alehouse.yaml. --json prints only the saved delegation status, not live readiness.`;

const rolePresetsOnly =
  "Every role in this session uses its own role preset; the default changes no route.";

/** The Delegation panel's choices as text, where the panel cannot open. */
function delegationSummary(routing: SessionRouting, command: string): string {
  const named = (name: string) => `${name}${routing.edited(name) ? "*" : ""}`;
  const { preset, followsDefault } = routing;
  const choices = followsDefault ? "on, off or a preset name" : "on or off";
  return [
    "Delegation · this session",
    "",
    `mode: ${routing.enabled ? routing.mode : "off"}`,
    ...(followsDefault && preset !== undefined ? [`default preset: ${named(preset)}`] : []),
    `presets: ${routing.presets.map(named).join(", ")}`,
    ...(!followsDefault ? [rolePresetsOnly] : []),
    "",
    `Change it with ${command} ${choices}. Use fullscreen Pi to see the full panel.`,
  ].join("\n");
}

/** Change this session's delegation from a command. Running Agents keep their route. */
function chooseDelegation(
  ctx: ExtensionContext,
  routing: SessionRouting,
  unfinished: () => number,
  arg: string,
): void {
  if (arg === "on") {
    if (routing.enabled) {
      notify(ctx, "Delegation is already on in this session.", "info");
      return;
    }
    routing.setEnabled(true);
    notify(ctx, "Delegation is on for this session.", "info");
    return;
  }
  if (arg === "off") {
    if (!routing.enabled) {
      notify(ctx, "Delegation is already off in this session.", "info");
      return;
    }
    const count = unfinished();
    if (count) {
      notify(ctx, cantTurnOff(count).text, "warning");
      return;
    }
    routing.setEnabled(false);
    notify(ctx, "Delegation is off: the agent_* tools are hidden until you turn it on.", "info");
    return;
  }
  if (!routing.presets.includes(arg)) {
    notify(ctx, `No preset named ${arg}. Presets: ${routing.presets.join(", ")}.`);
    return;
  }
  const choice = routing.usePreset(arg);
  notify(
    ctx,
    choice === "unchanged"
      ? rolePresetsOnly
      : routing.enabled
        ? `New Agents in roles without a role preset use ${arg} for this session.`
        : `New Agents in roles without a role preset use ${arg} once delegation is on.`,
    "info",
  );
}

function notify(
  ctx: ExtensionContext,
  message: string,
  level: "info" | "warning" | "error" = "warning",
): void {
  observeDisplay(() => ctx.ui.notify(message, level));
}

/** Say what a new session kept of the previous session's choices. */
function reportCarried(ctx: ExtensionContext, routing: SessionRouting, dropped: string[]): void {
  if (dropped.length)
    notify(ctx, `Delegation: ${routing.status()}. Could not carry over ${dropped.join(", ")}.`);
  else notify(ctx, `Kept the previous session's delegation choices: ${routing.status()}.`, "info");
}

interface LiveDelegation {
  readonly routing: SessionRouting;
  readonly unfinished: () => number;
  preset?: SessionPreset;
}

export default function steward(pi: ExtensionAPI): void {
  // Another extension's /clear can start a new session that keeps this one's choices.
  sessionHandoff();
  const supervision = new StewardSupervision(pi);
  /** This plugin lifetime's open Owner and its session routing. */
  let current: LiveDelegation | undefined;
  // Register while Pi loads the plugin, never after acquiring an Owner.
  pi.on("session_tree", () => current?.preset?.restore());
  /** Why this session has no Owner although roles are configured. */
  let unavailable: string | undefined;
  bindAgentTools(pi, async (ctx) => {
    // One YAML snapshot per Owner, plus an explicit handoff or this Pi
    // session's preset. Plain children come from Hearth.
    // Saved Off still opens the Owner, with its tools hidden, so the
    // session can turn it on.
    unavailable = undefined;
    const sessionId = ctx.sessionManager.getSessionId();
    const carried = takeCarriedChoices(sessionId);
    let opened = false;
    try {
      const saved = readStewardSessionOptions(ctx);
      if (saved.state !== "configured") return { state: saved.state };
      const routing = new SessionRouting(saved.settings, Object.keys(saved.options.roles));
      const hasUI = ctx.hasUI;
      const session = await openPluginSession(pi, ctx, {
        ...saved.options,
        router: createStewardRouter(saved.settings, routing),
        policy: {
          admission: () => routing.admission(),
          offered: () => routing.enabled,
          guideline: () => routing.guideline(),
          subscribe: (listener) => routing.subscribe(listener),
        },
        parentOnlyPackages: ALEHOUSE_PLUGINS,
        // Child activity feeds only the supervision UI and Lantern's Stats.
        ...(hasUI && {
          observeChild: supervision.observer(sessionId),
          onRunAdmitted: () => supervision.onRunAdmitted(),
        }),
      });
      if (session.state === "no_routes") {
        unavailable =
          "No saved role can run here: each lists a tool that is not active in this session or that a child cannot load (MCP, or from -e or an SDK host).";
        // Saved Off asked for no delegation; say why only when it is asked for.
        if (saved.settings.enabled) notify(ctx, unavailable);
      }
      if (session.state !== "open") return session;
      const live: LiveDelegation = { routing, unfinished: () => unfinishedWork(session) };
      let withdraw: (() => void) | undefined;
      const shutdown = (timeoutMs?: number) => {
        if (current === live) current = undefined;
        for (const cleanup of [withdraw, live.preset?.unsubscribe, () => supervision.detach()]) {
          try {
            cleanup?.();
          } catch {
            // A failed listener or UI cleanup must not block the Owner's drain.
          }
        }
        return session.shutdown(timeoutMs);
      };
      try {
        routing.offer(session.roles);
        const dropped = carried ? routing.restore(carried) : [];
        live.preset = bindSessionPreset(
          pi,
          ctx,
          sessionId,
          routing,
          carried !== undefined,
          (message) => notify(ctx, message),
        );
        current = live;
        withdraw = offerSessionChoices(sessionId, () => routing.choices());
        if (carried) reportCarried(ctx, routing, dropped);
        let supervised = false;
        try {
          supervised = supervision.attach(ctx, session, saved.presentation(), routing);
        } catch {
          // A stale context cannot be supervised; delegation itself is unaffected.
        }
        if (!supervised && hasUI)
          notify(
            ctx,
            "The Subagents widget and Agents panel could not start; delegation continues without them.",
          );
        const handle = { ...session, shutdown };
        opened = true;
        return handle;
      } finally {
        // Until the opener returns, Hearth has no handle with which to drain.
        if (!opened) await shutdown();
      }
    } finally {
      // The handoff was already consumed; leave open errors to Hearth.
      if (carried && !opened)
        notify(
          ctx,
          "The previous session's delegation choices were not kept: delegation did not open in this session.",
        );
    }
  });
  alehouseCommands(pi).registerCommand("alehouse-delegation", {
    description:
      "Steward: control delegation (panel, on/off, preset) or inspect settings and locate the guide",
    getArgumentCompletions: (prefix) => {
      if (/^settings\s+/u.test(prefix)) {
        const rest = prefix.replace(/^settings\s+/u, "");
        return ["--json", "--help"]
          .filter((flag) => flag.startsWith(rest))
          .map((flag) => ({ value: `settings ${flag}`, label: `settings ${flag}` }));
      }
      if (/\s/u.test(prefix)) return null;
      const choices = ["settings"];
      if (current) {
        choices.push("on", "off");
        if (current.routing.followsDefault) choices.push(...current.routing.presets);
      }
      return choices
        .filter((choice) => choice.startsWith(prefix))
        .map((value) => ({ value, label: value }));
    },
    async handler(this: ResolvedCommand | undefined, args, ctx) {
      const command = `/${this?.invocationName ?? "alehouse-delegation"}`;
      const trimmed = args.trim();
      const tokens = trimmed ? trimmed.split(/\s+/u) : [];
      if (tokens.length === 1 && tokens[0] === "--help") {
        notify(ctx, delegationUsage(command), "info");
        return;
      }
      if (tokens[0] === "settings") {
        if (tokens.length === 1) {
          const { message, level } = readDelegationSettingsReport(ctx);
          notify(ctx, message, level);
          return;
        }
        if (tokens.length === 2 && tokens[1] === "--json") {
          const status = delegationStatusJson(ctx);
          notify(
            ctx,
            JSON.stringify(status),
            status.state === "invalid_settings" ? "error" : "info",
          );
          return;
        }
        notify(
          ctx,
          settingsUsage(command),
          tokens.length === 2 && tokens[1] === "--help" ? "info" : "warning",
        );
        return;
      }
      const live = current;
      if (!live) {
        notify(
          ctx,
          unavailable ??
            `Delegation is not open in this session. Run ${command} settings to inspect saved settings and find the configuration guide.`,
          unavailable ? "warning" : "info",
        );
        return;
      }
      if (tokens.length === 0) {
        if (ctx.hasUI && supervision.openDelegation(ctx)) return;
        notify(ctx, delegationSummary(live.routing, command), "info");
        return;
      }
      if (tokens.length > 1) {
        notify(ctx, delegationUsage(command));
        return;
      }
      chooseDelegation(ctx, live.routing, live.unfinished, tokens[0]!);
    },
  });
}
