import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { applyPanelAppearance, panelAppearance } from "../../../packages/joinery/controls.ts";

export const plainTheme = { fg: (_role, text) => text, bold: (text) => text };

// Feed Pi's own terminal callback without opening a TTY.
export function testTerminal(columns = 80, rows = 24) {
  let input;
  const terminal = {
    columns,
    rows,
    start(callback) {
      input = callback;
    },
    stop() {},
    write() {},
    hideCursor() {},
    showCursor() {},
  };
  const mouse = ([x, y], action, button = 0) => input(`\x1b[<${button};${x + 1};${y + 1}${action}`);
  const press = (point) => mouse(point, "M");
  const release = (point) => mouse(point, "m");
  function click(point) {
    press(point);
    release(point);
  }
  return { terminal, key: (data) => input(data), mouse, press, release, click };
}

// A full screen of dots behind the panel stands in for Pi's focused editor.
export function startPanelScreen(t, tui, terminal, borderLabels = true) {
  const previous = panelAppearance();
  applyPanelAppearance({ borderLabels });
  const root = {
    render: () => Array(terminal.rows).fill(".".repeat(terminal.columns)),
    invalidate() {},
    getText: () => "",
    setText() {},
  };
  tui.setLayoutRoot(root);
  tui.setFocus(root);
  tui.start();
  t.after(() => {
    tui.stop({ preserveScreen: true });
    applyPanelAppearance(previous);
  });
  function paint() {
    tui.renderNow();
    return tui.getScreenLines().map(stripTerminalSequences);
  }
  return { root, paint };
}
