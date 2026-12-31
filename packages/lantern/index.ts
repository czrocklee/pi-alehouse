// Standalone Pi entry: observe the session supplied by the host.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { alehouseCommands } from "../../src/commands/entry.ts";
import { registerStats } from "./stats.ts";
import { registerMonitoring } from "./monitoring.ts";
import { registerFooter, registerLanternSettings } from "./footer.ts";
import { readLanternSettingsReport } from "./settings-report.ts";

export default function lanternExtension(pi: ExtensionAPI): void {
  registerLanternSettings(pi, (settings) => {
    const commands = alehouseCommands(pi);
    const { dialogRevision, healthRevision } = registerStats(
      pi,
      (ctx) => {
        const { message, level } = readLanternSettingsReport(ctx);
        ctx.ui.notify(message, level);
      },
      commands,
      () => monitors()?.interrupt(),
    );
    const monitors = registerMonitoring(pi, commands, settings, dialogRevision);
    registerFooter(pi, monitors, settings, dialogRevision, healthRevision);
  });
}
