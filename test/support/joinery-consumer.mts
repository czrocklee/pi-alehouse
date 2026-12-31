import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { sep } from "node:path";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type {
  Component,
  OverlayHandle,
  OverlayOptions,
  Terminal,
  TUI,
  TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type {
  PanelHandle,
  PanelHint,
  PanelOptions,
  PanelRow,
  PanelSpan,
  PanelTheme,
} from "@pi-alehouse/joinery";
import type {
  PanelAppearance,
  CenteredPanelLayout,
  CenteredResize,
  FrameEdges,
  PanelEdge,
  ResizeMouse,
  StackMember,
} from "@pi-alehouse/joinery/controls";

// Check transitive runtime imports as well as the compiler's inputs.
const consumer = realpathSync(process.cwd()) + sep;
registerHooks({
  resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context);
    if (!result.url.startsWith("node:")) {
      const path = realpathSync(fileURLToPath(result.url));
      assert.ok(path.startsWith(consumer), `non-consumer runtime import: ${specifier} -> ${path}`);
    }
    return result;
  },
});
const { Box, Container, stripTerminalSequences, TuiAltScreen, TuiMainScreen, visibleWidth } =
  await import("@earendil-works/pi-tui");
const { openCenteredPanel, openDockedPanel } = await import("@pi-alehouse/joinery");
const controls = await import("@pi-alehouse/joinery/controls");
const { applyPanelAppearance, panelAppearance } = controls;
const format = await import("@pi-alehouse/joinery/format");
const other = await import("./other/entry.mjs");
const deepImport: string = "@pi-alehouse/joinery/lib/internal/panel-chrome.mjs";
await assert.rejects(import(deepImport), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });

const theme: PanelTheme = { fg: (_role, text) => text, bold: (text) => text };
assert.equal(controls.panelChrome.title(theme, "Build", "local"), "Build · local");
assert.equal(controls.panelChrome.columnHeader(theme, "Status"), "Status");
assert.equal(controls.shortcutHint(theme, "accept", "c"), "accept");
assert.equal(controls.shortcutHint(theme, "close", "Esc"), "Esc close");
assert.equal(
  controls.fitKeyHints(theme, 40, [{ key: "Esc", label: "close", role: "escape" }]).text,
  "Esc close",
);
assert.deepEqual(format.formatOccupancy(93), { text: "93%", level: "error" });
for (const removed of [
  "bindBottomFooter",
  "layoutFooterTray",
  "PANEL_FRAME",
  "PANEL_CLOSE_COLUMNS",
  "frameGlyphs",
  "panelCloseHit",
  "panelCloseTail",
  "panelInlay",
  "panelInsetLabelRows",
  "panelTitleRow",
  "centeredPanelTitleWidth",
  "focusOrigin",
  "focusRevealed",
  "DOCK_BOTTOM_ROWS",
  "dockRoom",
]) {
  assert.equal(
    (controls as Record<string, unknown>)[removed],
    undefined,
    `removed low-level helper ${removed} must not leak from /controls`,
  );
}
const esc = "\x1b";
const noop = () => {};
let input: (data: string) => void = () => assert.fail("TUI did not start");
const terminal: Terminal = {
  columns: 100,
  rows: 28,
  kittyProtocolActive: false,
  start(onInput) {
    input = onInput;
  },
  stop: noop,
  drainInput: async () => {},
  write: noop,
  moveBy: noop,
  hideCursor: noop,
  showCursor: noop,
  clearLine: noop,
  clearFromCursor: noop,
  clearScreen: noop,
  setTitle: noop,
  setProgress: noop,
  setProgramStatus: noop,
};

// Use Pi's real focus handling and compositor through public TUI methods.
// Observe real handles; neither the renderer nor its input routing is replaced.
class FixtureTui extends TuiAltScreen {
  lastHandle: OverlayHandle | undefined;
  rendersRequested = 0;

  override showOverlay(component: Component, options?: OverlayOptions) {
    return (this.lastHandle = super.showOverlay(component, options));
  }

  override requestRender(force?: boolean) {
    this.rendersRequested++;
    super.requestRender(force);
  }
}

assert.notEqual(openDockedPanel, other.openDockedPanel, "distinct installed instances");
const regular: TUI = new TuiMainScreen(terminal);
for (const open of [openCenteredPanel, openDockedPanel]) {
  assert.throws(
    () => open(regular, theme, { title: "Not fullscreen", renderBody: () => [] }),
    /fullscreen/iu,
  );
  assert.equal(regular.hasOverlay(), false);
}

const tui = new FixtureTui(terminal, false, undefined, { copyOnSelect: false });
const rootInput: string[] = [];
// Stands in for Pi's editor, which has the keyboard by default.
const root = {
  focused: false,
  handleInput: (data: string) => rootInput.push(data),
  render: () => Array.from({ length: terminal.rows }, () => "Fixture transcript"),
  invalidate: noop,
  getText: () => "",
  setText: noop,
};
tui.setLayoutRoot(root);
tui.setFocus(root);
const paint = () => {
  tui.renderNow();
  return tui.getScreenLines().map(stripTerminalSequences);
};
const currentHandle = () => {
  assert.ok(tui.lastHandle);
  return tui.lastHandle;
};
const bounds = (handle: OverlayHandle) => {
  const rect = handle.getBounds();
  assert.ok(rect, "the native overlay painted bounds");
  return rect;
};

function checkCenteredLayouts() {
  class ReceiverLayout implements CenteredPanelLayout {
    readonly theme = theme;
    readonly minWidth = 30;
    #viewport = { columns: 80, rows: 24 };
    #minHeight = 4;
    #calls: string[] = [];

    get minHeight() {
      return this.#minHeight;
    }

    set minHeight(value: number) {
      this.#minHeight = value;
    }

    get calls(): readonly string[] {
      return this.#calls;
    }

    terminal() {
      return this.#viewport;
    }

    changed() {
      this.#calls.push("changed");
    }

    requestRender() {
      this.#calls.push("render");
    }
  }

  const calls: string[] = [];
  const literal = {
    theme,
    minWidth: 30,
    minHeight: 4,
    terminal: () => terminal,
    changed: () => calls.push("changed"),
    requestRender: () => calls.push("render"),
    calls,
  };
  const width = 38;
  const side = controls.panelChrome.side(theme);
  const lines = [
    controls.panelChrome.rule(theme, width, "top"),
    ...Array.from({ length: 4 }, () => side + " ".repeat(width - 2) + side),
    controls.panelChrome.rule(theme, width, "bottom"),
  ];
  for (const layout of [literal, new ReceiverLayout()]) {
    const resize = controls.createCenteredPanel(layout);
    assert.equal(resize.height, undefined);
    assert.match(resize.paint(lines, width)[0] ?? "", /□/u);
    const press: ResizeMouse = {
      type: "press",
      button: "left",
      x: 0,
      y: 0,
      screenX: 10,
      screenY: 10,
    };
    const capture = resize.mouse(press);
    assert.ok(capture?.capture, "a border press captures the pointer");
    capture.target.component.handleMouse({ ...press, type: "release" });
    assert.deepEqual(layout.calls, ["render", "render"], "press/release only repaint the frame");

    assert.equal(resize.input("\x1b[12~"), true); // F2
    assert.equal(resize.modal, true);
    assert.match(resize.paint(lines, width)[0] ?? "", /\bResize\b/u);
    assert.equal(resize.input("\x1b[B"), true); // Down
    assert.equal(resize.input("\r"), true); // Enter
    assert.equal(resize.modal, false);
    assert.equal(resize.height, 8);
    layout.minHeight = 10;
    assert.equal(resize.height, 10, "the live minimum still applies after keyboard resize");
    layout.minHeight = 4;
    assert.equal(resize.height, 8, "lowering the minimum restores the requested height");
    assert.deepEqual(layout.calls, ["render", "render", "changed", "changed", "changed"]);
  }
}

const closed: string[] = [];
tui.start();
try {
  assert.equal(controls.watchTerminalFocusLoss(regular, noop), undefined);
  let losses = 0;
  const watch = controls.watchTerminalFocusLoss(tui, () => losses++);
  assert.ok(watch && watch.current());
  input("\x1b[O");
  input("\x1b[I");
  watch.dispose();
  assert.equal(watch.current(), false);
  input("\x1b[O");
  input("\x1b[I");
  assert.equal(losses, 1);
  assert.deepEqual(rootInput, []);

  const field = { ...root, render: () => ["Field"] };
  const standalone = tui.showOverlay(field, { nonCapturing: true });
  standalone.focus();
  assert.deepEqual(controls.readPanelKeyboard(tui), { kind: "other", owner: field });
  standalone.hide();

  // Even a raised passive mirror cannot transfer a visible capture's field.
  const box = new Box();
  box.addChild(field);
  const container = new Container();
  container.addChild(box);
  const capture = tui.showOverlay(container);
  let visible = true;
  const pin = tui.showOverlay(field, { nonCapturing: true, visible: () => visible });
  pin.focus();
  assert.deepEqual(controls.readPanelKeyboard(tui), { kind: "unknown", owner: field });
  visible = false;
  assert.deepEqual(controls.readPanelKeyboard(tui), { kind: "popup", owner: field });
  visible = true;
  capture.focus();
  tui.setFocus(field);
  assert.equal(controls.readPanelKeyboard(tui).kind, "popup");
  pin.hide();
  capture.hide();
  assert.deepEqual(controls.readPanelKeyboard(tui), { kind: "editor", owner: root });
  tui.setFocus(field);
  assert.deepEqual(controls.readPanelKeyboard(tui), { kind: "unknown", owner: field });
  tui.setFocus(root);

  const inlaidLabels: PanelAppearance = { borderLabels: true };
  applyPanelAppearance(inlaidLabels);
  assert.deepEqual(other.panelAppearance(), inlaidLabels);
  checkCenteredLayouts();
  const panelInput: string[] = [];
  const pointerInput: [string, number][] = [];
  let revision = 1;
  const errors: unknown[] = [];
  const closeFailure = new Error("Fixture async close failed");
  const centerOptions: PanelOptions = {
    title: "Fixture center",
    width: 38,
    footer: "Fixture footer",
    renderBody(width, maxRows) {
      assert.ok(width > 0 && maxRows > 0);
      const accent: PanelSpan = { text: "body", color: "accent", bold: true };
      const rows: readonly PanelRow[] = ["Centered body", ["Styled ", accent]];
      return rows;
    },
    handleInput(data) {
      panelInput.push(data);
    },
    pointerRevision: (rows) => `${revision}:${rows}`,
    handlePointer(event, rows) {
      pointerInput.push([event.type, rows]);
      return true;
    },
    async onClose() {
      closed.push("center");
      await setImmediate();
      throw closeFailure;
    },
    onError(error) {
      errors.push(error);
    },
  };
  const center: PanelHandle = openCenteredPanel(tui, theme, centerOptions);
  const centerHandle = currentHandle();
  assert.equal(centerHandle.isFocused(), true);
  assert.equal(root.focused, false);
  const inlaid = paint();
  const initial = bounds(centerHandle);
  assert.equal(initial.width, 38);
  assert.equal(initial.col, Math.floor((terminal.columns - initial.width) / 2));
  assert.match(inlaid[initial.row] ?? "", /Fixture center/u);
  assert.ok(inlaid.some((row) => row.includes("Centered body")));
  assert.ok(inlaid.some((row) => row.includes("Styled body")));
  assert.ok(inlaid.some((row) => row.includes("Fixture footer")));

  const press = `\x1b[<0;${initial.col + 3};${initial.row + 2}`;
  center.setInputBlocked(true);
  input(`${press}M`);
  center.setInputBlocked(false);
  input(`${press}m`);
  assert.deepEqual(pointerInput, []);
  input(`${press}M`);
  revision++;
  paint();
  input(`${press}m`);
  input(`${press}M`);
  paint();
  input(`${press}m`);
  assert.deepEqual(pointerInput, [
    ["press", 2],
    ["cancel", 0],
    ["press", 2],
    ["release", 2],
    ["click", 2],
  ]);

  const beforeInset = tui.rendersRequested;
  other.applyPanelAppearance({ borderLabels: false });
  assert.equal(controls.panelChrome.layout({ framed: true }).top.placement, "inside");
  assert.equal(panelAppearance().borderLabels, false);
  assert.ok(tui.rendersRequested > beforeInset, "the mounted panel requested a repaint");
  const inset = paint();
  const insetBounds = bounds(centerHandle);
  assert.doesNotMatch(inset[insetBounds.row] ?? "", /Fixture center/u);
  assert.match(inset[insetBounds.row + 1] ?? "", /Fixture center/u);
  assert.ok(insetBounds.height > initial.height);
  assert.equal(centerHandle.isFocused(), true, "an appearance change preserves focus");

  input("q");
  assert.deepEqual(panelInput, ["q"], "focused panel receives unhandled keys");
  input("\x1b[12~"); // F2: enter keyboard resize.
  input("\x1b[C"); // Right: grow one column.
  input("\r"); // Enter: commit.
  const resized = paint();
  const frame = bounds(centerHandle);
  assert.ok(frame.width > initial.width, "keyboard resize changed actual bounds");
  assert.deepEqual(panelInput, ["q"], "resize input is owned by the panel");

  // Send real SGR mouse sequences to the painted inset close control. The old
  // inlaid hit row is now bare border and must not close the panel.
  const closeRow = frame.row + 1;
  const closeLine = resized[closeRow] ?? "";
  const glyph = closeLine.indexOf("✕");
  assert.ok(glyph >= 0, "the inset close control is painted");
  const closeX = visibleWidth(closeLine.slice(0, glyph));
  const mouse = (y: number, release = false) =>
    input(`\x1b[<0;${closeX + 1};${y + 1}${release ? "m" : "M"}`);
  mouse(frame.row);
  mouse(frame.row, true);
  assert.equal(centerHandle.isFocused(), true, "clicking the old close row does not close");
  assert.equal(closed.length, 0);
  paint();
  mouse(closeRow);
  assert.equal(closed.length, 0, "a press alone does not close");
  mouse(closeRow, true);
  assert.equal(tui.hasOverlay(), false);
  assert.equal(tui.getFocusedComponent(), root, "mouse dismissal restores Pi's previous focus");
  center.close();
  assert.deepEqual(closed, ["center"], "closing by handle after a mouse dismissal is inert");

  controls.applyPanelAppearance({ borderLabels: true });
  assert.equal(panelAppearance().borderLabels, true);
  assert.equal(
    other.panelAppearance().borderLabels,
    true,
    "both copies share the controls appearance",
  );
  let page: string | undefined = "models";
  const bottom = openDockedPanel(tui, theme, {
    title: "Dock bottom",
    scope: "fixture",
    width: 31,
    renderBody: () => [page ?? "First docked body"],
    back: () =>
      page === undefined
        ? undefined
        : {
            name: page,
            run: () => {
              page = undefined;
            },
          },
    onClose() {
      closed.push("bottom");
    },
  });
  const bottomHandle = currentHandle();
  paint();
  const narrow = bounds(bottomHandle);
  assert.equal(narrow.width, 31);
  assert.equal(bottomHandle.isFocused(), true);
  page = "roles";
  input(esc);
  assert.equal(page, "roles", "the painted back layer has been replaced");
  paint();
  input(esc);
  assert.equal(page, undefined, "the next Escape leaves the visible layer");
  paint();
  // This consumer has only the TUI peer. Mirror Pi's stable widget reference:
  // methods (including valueOf) receive the live renderer as their receiver.
  const reference = new Proxy({} as TUI, {
    get(_target, property) {
      const value = Reflect.get(tui, property, tui);
      return typeof value === "function" ? value.bind(tui) : value;
    },
  });
  const top = other.openDockedPanel(reference, theme, {
    title: "Dock top",
    width: 44,
    allowCloseWhileBlocked: true,
    closeKey: "alt+s",
    renderBody: () => ["Second docked body"],
    onClose() {
      closed.push("top");
    },
  });
  const topHandle = currentHandle();
  assert.equal(bottomHandle.isFocused(), true, "the wider column is not yet measured");
  const stacked = paint();
  const lower = bounds(bottomHandle);
  const upper = bounds(topHandle);
  assert.deepEqual(
    [lower.width, upper.width, lower.row, upper.row],
    [44, 44, narrow.row, narrow.row - upper.height],
    "separate copies share the same dock through raw and stable references",
  );
  assert.equal(upper.col, lower.col);
  assert.equal(lower.col + lower.width, terminal.columns, "the column is right-aligned");
  assert.match(stacked[lower.row] ?? "", /Dock bottom · fixture/u);
  assert.match(stacked[upper.row] ?? "", /Dock top/u);
  assert.equal(bottomHandle.isFocused(), true, "the first paint is passive");
  top.focus();
  assert.equal(topHandle.isFocused(), true);
  assert.equal(bottomHandle.isFocused(), false);

  top.setInputBlocked(true);
  input("\x1bs");
  assert.deepEqual(closed, ["center", "top"], "the blocked dock still accepts its close key");
  top.close();
  paint();
  assert.equal(bottomHandle.isFocused(), true, "disposing the top restores the underlying focus");
  assert.equal(bounds(bottomHandle).width, narrow.width, "disposing releases the preferred width");
  input(esc);
  bottom.close();
  assert.equal(tui.hasOverlay(), false);
  assert.equal(tui.getFocusedComponent(), root);
  assert.equal(root.focused, true);
  assert.deepEqual(closed, ["center", "top", "bottom"]);
  input("q");
  assert.deepEqual(rootInput, ["q"], "native input resumes after panel disposal");

  const member = controls.joinDock(tui);
  let custom: ReturnType<typeof controls.mountPassiveDock>;
  const view = {
    set focused(value: boolean) {
      custom.onFocusChange(value);
    },
    render() {
      member.measure(3);
      return ["Custom dock", "body", "end"];
    },
    invalidate: noop,
  };
  custom = controls.mountPassiveDock(tui, view, member, {
    width: 30,
    restoreAfterInterruption: false,
  });
  assert.equal("setHidden" in custom, false);
  assert.equal("unfocus" in custom, false);
  paint();
  assert.equal(tui.getFocusedComponent(), root);
  custom.focus();
  assert.ok(custom.isFocused());
  tui.setFocus(root);
  input("w");
  assert.deepEqual(rootInput, ["q", "w"], "the custom dock gave the keyboard back");
  const popup = tui.showOverlay(
    { render: () => ["Popup"], invalidate: noop },
    { nonCapturing: true, width: 15 },
  );
  popup.focus();
  custom.focus();
  assert.ok(custom.isFocused());
  custom.hide();
  member.leave();
  assert.ok(popup.isFocused(), "the dock displaced a different owner after mounting");
  popup.hide();
  assert.equal(tui.getFocusedComponent(), root);
  const requests = tui.rendersRequested;
  other.applyPanelAppearance({ borderLabels: false });
  assert.equal(
    tui.rendersRequested,
    requests,
    "disposed panels no longer observe appearance changes",
  );
  assert.deepEqual(errors, [], "panel teardown does not wait for the close callback");
  await setImmediate();
  assert.deepEqual(errors, [closeFailure], "a late close failure still reaches the plugin");

  const slot = new Container();
  tui.setLayoutRoot(slot);
  function show(component: Component) {
    slot.clear();
    slot.addChild(component);
    tui.setFocus(component);
  }
  show(root);
  const dialog = { render: () => ["Continue?"], invalidate: noop };
  for (const restore of [true, false]) {
    const keys: string[] = [];
    const dock = openDockedPanel(tui, theme, {
      title: "Policy",
      ...(restore ? {} : { restoreAfterInterruption: false }),
      renderBody: () => ["Dock body"],
      handleInput(data) {
        keys.push(data);
      },
    });
    assert.ok(currentHandle().isFocused());
    paint();
    show(dialog);
    assert.deepEqual(controls.readPanelKeyboard(tui), { kind: "inline", owner: dialog });
    assert.doesNotMatch(paint().join("\n"), /Dock body/u);
    show(root);
    assert.match(paint().join("\n"), /Dock body/u);
    await setImmediate();
    assert.equal(currentHandle().isFocused(), restore);
    const before: number = rootInput.length;
    input("x");
    assert.deepEqual(rootInput.slice(before), restore ? [] : ["x"]);
    dock.focus();
    input("y");
    assert.deepEqual(keys, restore ? ["x", "y"] : ["y"]);
    const parent = tui.getFocusedComponent();
    assert.ok(parent);
    if (!restore) {
      let handoff: ReturnType<typeof controls.beginDockChild>;
      const child = {
        ...dialog,
        set focused(value: boolean) {
          handoff?.focusChanged(value);
        },
      };
      handoff = controls.beginDockChild(tui, child);
      assert.ok(handoff);
      const handle = controls.mountOverlay(tui, child);
      assert.ok(handle.isFocused());
      assert.ok(handoff.close(handle));
      await setImmediate();
      assert.equal(tui.getFocusedComponent(), parent);
    }
    const popup = tui.showOverlay(dialog);
    assert.ok(popup.isFocused());
    popup.hide();
    input("z");
    assert.equal(tui.getFocusedComponent(), restore ? parent : root);
    assert.equal(keys.at(-1), restore ? "z" : "y");
    if (!restore) assert.equal(rootInput.at(-1), "z");
    dock.close();
  }
} finally {
  tui.stop({ preserveScreen: true });
}
console.log("Installed Joinery: centered panels, shared docks and controls passed");

// Compile-time checks only: ensure a strict consumer doesn't see an untyped
// entry or acquire permissive signatures for these model-independent controls.
function checkTypes(host: TUI, event: TuiMouseEvent) {
  const clicks = controls.createClickTargets();
  const { pressed, clicked } = clicks.mouse(event, (target) => target.name !== "disabled");
  if (pressed) clicks.cancel();
  clicked?.run();
  const reset: PanelHint = { key: "R", label: "reset", target: "slot-2", action: noop };
  const actions: PanelHint[] = [reset];
  // @ts-expect-error targets are stable names, not callbacks
  actions.push({ ...reset, target: noop });
  const layout: CenteredPanelLayout = {
    host,
    backdrop: controls.createBackdropDismiss(),
    theme,
    requestRender: () => host.requestRender(),
    terminal: () => host.terminal,
    minWidth: 30,
    minHeight: 5,
    changed: () => host.requestRender(),
  };
  const resize: CenteredResize = controls.createCenteredPanel(layout);
  const edge: FrameEdges | undefined = resize.edges;
  const mouse: ResizeMouse = { type: "press", button: "left", x: 0, y: 0 };
  const frame: string = controls.panelChrome.rule(theme, 38, "top", { edges: edge });
  resize.paint([frame], 38);
  resize.mouse(mouse);

  const palette = { borderAccent: "a", borderMuted: "m" };
  controls.panelChrome.rule({ fg: (role, text) => palette[role] + text }, 38, "top");
  const legacy = {
    colors: palette,
    bold: false,
    fg: (role: keyof typeof palette, text: string) => palette[role] + text,
  };
  controls.panelChrome.rule(legacy, 38, "bottom");

  const stack = controls.joinDock(host) satisfies StackMember;
  controls.stackedOverlayOptions(stack, { width: 38 });
  if (stack.isPainted()) stack.requestRender();
  stack.leave();
  // @ts-expect-error custom frame layout uses a numeric minimum width
  controls.createCenteredPanel({ ...layout, minWidth: "30" });
  // @ts-expect-error frame rules have a fixed set of kinds
  controls.panelChrome.rule(theme, 38, "left", { edges: edge });
  // @ts-expect-error shortcut hints take a textual key
  controls.shortcutHint(theme, "select", 1);
  const hints: PanelEdge<() => void> = controls.fitPanelEdge(theme, 38, [
    { key: "Enter", label: "open", role: "main", action: noop },
  ]);
  hints.areas.forEach(({ action }) => action());
  // @ts-expect-error a hint's importance is one of the four roles
  controls.fitKeyHints(theme, 38, [{ key: "Enter", label: "open", role: "first" }]);
  // @ts-expect-error a share is a number
  format.formatPercent("40");
  // @ts-expect-error border labels are a boolean, not a placement name
  assert.throws(() => applyPanelAppearance({ borderLabels: "border" }), TypeError);
  // @ts-expect-error body rendering must return text rows
  openCenteredPanel(host, theme, { title: "Bad body", renderBody: () => [123] });
  // @ts-expect-error body rendering is synchronous even though close may be async
  openCenteredPanel(host, theme, { title: "Async body", renderBody: async () => ["body"] });
  // @ts-expect-error a width is a number of terminal cells
  openDockedPanel(host, theme, { title: "Bad width", width: "30", renderBody: () => [] });
}
