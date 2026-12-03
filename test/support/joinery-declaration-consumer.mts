import {
  createPanelCloseControl,
  createPanelTextSelection,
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
