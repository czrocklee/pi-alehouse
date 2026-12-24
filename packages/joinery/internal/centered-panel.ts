import {
  matchesKey,
  sliceByColumn,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  type OverlayOptions,
} from "@earendil-works/pi-tui";
import { createClickTargets } from "./click-targets.ts";
import { fitKeyHints, joinGroups, movingKey, type PartTheme } from "./panel-parts.ts";
import { resolveTuiRenderer } from "./tui-renderer-identity.mjs";
import {
  createCenteredResize,
  type CenteredResize,
  type CenteredPanelLayout,
  type ResizeHints,
  type ResizeToolkit,
} from "./centered-resize.mjs";

export type { CenteredPanelLayout, CenteredResize, ResizeMouse } from "./centered-resize.mjs";

const resizeKey: ResizeToolkit["resizeKey"] = (data, modal) => {
  if (matchesKey(data, "f2")) return "f2";
  if (!modal) return;
  if (matchesKey(data, "escape")) return "undo";
  if (matchesKey(data, "enter")) return "keep";
  if (matchesKey(data, "z") || matchesKey(data, "shift+z")) return "zoom";
  const move = movingKey(data);
  if (move === "left" || move === "right" || move === "up" || move === "down") return move;
};

function resizeHints(chrome: CenteredPanelLayout["theme"]): ResizeHints {
  const targets = createClickTargets();
  const theme: PartTheme = {
    fg: (color, text) => chrome.fg(color === "accent" ? "accent" : "muted", text),
    bold: (text) => chrome.bold(text),
  };
  const title = "Resize";
  const prefix = visibleWidth(`${title} · `);
  return {
    label(width, x, y, { zoom, keep, undo }) {
      const hints = fitKeyHints(theme, width - prefix, [
        { key: "↑↓←→", label: "size", role: "move" },
        { key: "Z", label: "zoom", action: { name: "zoom", run: zoom } },
        {
          key: "Enter",
          label: "keep",
          role: "main",
          action: { name: "keep", run: keep, leaves: true },
        },
        {
          key: "Esc",
          label: "undo",
          role: "escape",
          action: { name: "undo", run: undo, leaves: true },
        },
      ]);
      targets.clear();
      targets.add(x + prefix, y, hints.areas);
      return joinGroups(theme, [theme.fg("accent", theme.bold(title)), hints.text]);
    },
    press: (x, y) => !!targets.press({ x, y }),
    click: (x, y, clickCount) => targets.click({ x, y, clickCount })?.run,
  };
}

/** Same Pi adapter for every centered panel, such as Agents and Stats. Pi's
 * fullscreen compositor always paints overlays. A pure frame change doesn't need to ask
 * the underlying transcript for new content; other hosts can repaint normally. */
export function createCenteredPanel(options: CenteredPanelLayout): CenteredResize {
  const { host } = options;
  const renderer = resolveTuiRenderer(host);
  const repaintFrame = () => {
    if (renderer && renderer !== host && resolveTuiRenderer(host) !== renderer) return;
    const viewOnly: unknown = renderer && Reflect.get(renderer, "requestViewRender");
    if (typeof viewOnly === "function") Reflect.apply(viewOnly, renderer, []);
    else options.requestRender();
  };
  return createCenteredResize(
    options,
    {
      resizeKey,
      sliceByColumn,
      stripTerminalSequences,
      truncateToWidth,
      visibleWidth,
      hints: resizeHints(options.theme),
    },
    repaintFrame,
  );
}

/** Pi evaluates custom overlayOptions once, but reads the returned object's
 * dimensions each layout. Keep auto content measurement lazy, and don't let an
 * automatic minWidth push a maximized or manual frame out of its margins. */
export function centeredPanelOptions(
  resize: () => CenteredResize | undefined,
  auto: Pick<OverlayOptions, "width" | "minWidth" | "maxHeight" | "margin">,
): OverlayOptions {
  return {
    anchor: "center",
    get width() {
      return resize()?.width ?? auto.width;
    },
    get minWidth() {
      return resize()?.width === undefined ? auto.minWidth : undefined;
    },
    get maxHeight() {
      return resize()?.height ?? auto.maxHeight;
    },
    get margin() {
      return auto.margin;
    },
  };
}
