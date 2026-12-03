import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { openCenteredPanel, type PanelHandle } from "@pi-alehouse/joinery";

// With staged Joinery installed beside this plugin, load it with pi -e and run /joinery-panel.
export default function (pi: ExtensionAPI) {
  const widget = "joinery-panel-example";
  const title = "Joinery example";
  const body = "Hello from an independent Pi extension.";
  let host: { tui: TUI; theme: Theme } | undefined;
  let panel: PanelHandle | undefined;
  let generation = 0;

  function reset() {
    generation++;
    panel?.close();
    host = undefined;
  }

  pi.on("session_start", (_event, ctx) => {
    reset();
    if (ctx.mode !== "tui" || !ctx.hasUI) return;
    const current = generation;
    // Pi passes its live TUI reference and theme. This widget adds no rows.
    ctx.ui.setWidget(widget, (tui, theme) => {
      if (current === generation) host = { tui, theme };
      return { render: () => [], invalidate() {} };
    });
  });

  pi.registerCommand("joinery-panel", {
    description: "Toggle the Joinery example panel",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui" || host?.tui.mode !== "fullscreen") {
        const summary = `${title}: ${body}`;
        if (ctx.hasUI) ctx.ui.notify(summary, "info");
        else console.error(summary); // Keep structured stdout intact in headless modes.
        return;
      }
      if (panel) panel.close();
      else {
        panel = openCenteredPanel(host.tui, host.theme, {
          title,
          // A row is plain text or spans; the host theme paints a span's color.
          renderBody: () => [
            body,
            [{ text: "Run /joinery-panel again to close.", color: "muted" }],
          ],
          onClose: () => {
            panel = undefined;
          },
        });
      }
    },
  });

  pi.on("session_shutdown", (_event, ctx) => {
    reset();
    if (ctx.mode === "tui" && ctx.hasUI) ctx.ui.setWidget(widget, undefined);
  });
}
