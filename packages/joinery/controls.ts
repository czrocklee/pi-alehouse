/** Composable layout and interaction controls for Pi terminal surfaces. */
export {
  applyPanelAppearance,
  onPanelAppearanceChange,
  panelAppearance,
  type PanelAppearance,
} from "./internal/panel-chrome.mjs";
export {
  panelChrome,
  type ChromeLayout,
  type FrameEdges,
} from "./internal/panel-chrome-surface.ts";
export { createBackdropDismiss } from "./internal/centered-dismiss.mjs";
export {
  centeredPanelOptions,
  createCenteredPanel,
  type CenteredPanelLayout,
  type CenteredResize,
  type ResizeMouse,
} from "./internal/centered-panel.ts";
export type { StackMember, StackedOverlayOptions } from "./internal/dock.mjs";
export { readPanelKeyboard, stackedOverlayOptions } from "./internal/pi-keyboard.ts";
export { beginDockChild, interruptPanelFocus } from "./dock-focus.ts";
export {
  createPanelCloseControl,
  type PanelCloseControl,
} from "./internal/panel-close-control.mjs";
export {
  createPanelTextSelection,
  type PanelTextSelection,
} from "./internal/panel-text-selection.mjs";
export { watchTerminalFocusLoss } from "./internal/panel-close-hover.mjs";
export { dialogHasKeyboard, joinDock, mountOverlay, mountPassiveDock } from "./dialog-guard.ts";
export { shortcutHint } from "./internal/shortcut-hint.mjs";
export {
  createClickTargets,
  type ClickTarget,
  type ClickTargets,
} from "./internal/click-targets.ts";
export {
  fitKeyHints,
  fitPanelEdge,
  fitTabs,
  joinGroups,
  listCursor,
  movingKey,
  scrollThumb,
  type KeyHint,
  type MovingKey,
  type PanelEdge,
  type PanelPart,
  type PanelPosition,
  type PanelScroll,
  type PanelTab,
  type PartArea,
  type PartTheme,
} from "./internal/panel-parts.ts";
