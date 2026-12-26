import type { TUI } from "@earendil-works/pi-tui";
import { openCenteredPanel, openDockedPanel, type PanelTheme } from "@pi-alehouse/joinery";
import {
  createPanelCloseControl,
  createPanelTextSelection,
  mountPassiveDock,
  panelChrome,
  stackedOverlayOptions,
} from "@pi-alehouse/joinery/controls";

// A plugin library should be able to export these inferred results without
// annotating them or reaching into Joinery's private modules.
export const selectionFor = (component: object) => createPanelTextSelection({ component });
export const closeControlFor = (options: Parameters<typeof createPanelCloseControl>[0]) =>
  createPanelCloseControl(options);
export const chromeFor = (framed: boolean) => panelChrome.layout({ framed });
export const stackOptionsFor = (...args: Parameters<typeof stackedOverlayOptions>) =>
  stackedOverlayOptions(...args);
export const passiveDockFor = (...args: Parameters<typeof mountPassiveDock>) =>
  mountPassiveDock(...args);

declare const passive: ReturnType<typeof passiveDockFor>;
// @ts-expect-error Native fallback would bypass Joinery's focus return.
passive.unfocus();
// @ts-expect-error A passive dock closes with hide(), not setHidden().
passive.setHidden(true);

// Existing adapters need neither an extra role nor a public palette.
declare const palette: Record<
  "borderAccent" | "borderMuted" | "accent" | "muted" | "dim" | "success" | "warning" | "error",
  string
>;
const fixed: PanelTheme = { fg: (role, text) => palette[role] + text, bold: (text) => text };
class Adapter {
  private colors = palette;
  fg(role: keyof typeof palette, text: string) {
    return this.colors[role] + text;
  }
  bold = fixed.bold;
}
declare const host: TUI;
const adapter = new Adapter();
const options = { title: "Test", renderBody: () => [] };
openCenteredPanel(host, adapter, options);
openDockedPanel(host, adapter, options);
panelChrome.rule(adapter, 9, "top", { focused: false });
panelChrome.titleRows(adapter, 9, "Test");
panelChrome.labelRows(adapter, 9, "Test", "bottom");
