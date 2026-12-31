# Alehouse Joinery

Layout, decoration and interaction controls for Pi terminal UIs. Give Joinery a
fullscreen Pi TUI, its theme and some text; it supplies the frame, keyboard and mouse
controls, and focus handoff. For a complete plugin, see `examples/joinery-panel.ts`
in the source checkout. No launcher, Agent, model, footer or permission service is
required. This is a **private local preview**, not a published package or a Pi
extension. Use `@pi-alehouse/joinery` as a library dependency of your own plugin, not
as something users must enable separately. The tested host peer is Pi TUI 1.10.0.

## Optional Pi theme

If your terminal uses the extended Base16 palette, you can use
[alehouse-base16-terminal.json](themes/alehouse-base16-terminal.json) for the whole
Pi interface. The theme expects terminal indices 16–21 to hold `base09`, `base0F`,
`base01`, `base02`, `base04` and `base06`, respectively. It doesn't configure the
terminal. For light terminals, use a [personal copy with `"appearance":
"light"`](https://github.com/czrocklee/pi-alehouse/blob/main/docs/user/install.md#optional-pi-theme-alehouse-base16-terminal)
instead of the packaged file. The same guide explains why HTML exports can be hard to
read even on a compatible terminal.

**Unmodified theme:** Unless Pi already lists `alehouse-base16-terminal`, add the
absolute path to this package's `themes/alehouse-base16-terminal.json` to the
`themes` array in your Pi user `settings.json`. Restart Pi and choose
**`/settings` → Theme → `alehouse-base16-terminal`**.
Importing Joinery neither loads nor selects it.

## Open a panel

The factories use your live renderer and throw outside fullscreen mode. Use a summary in
regular/RPC mode. The host owns approvals and session lifetime: don't open a panel
over a pending approval dialog Joinery can't see, such as one queued behind another
dialog or shown as an overlay. Close the handle before replacing the UI or ending
its session.

```ts
import { openCenteredPanel, openDockedPanel } from "@pi-alehouse/joinery";

// From your own Pi UI integration, with the host's fullscreen tui and theme:
const panel = openCenteredPanel(tui, theme, {
  title: "Build results",
  renderBody: () => ["16 checks passed", "No failures"],
});
// Later, e.g. on session shutdown. Safe after the user has already closed it.
panel.close();
```

Use `openDockedPanel(tui, theme, options)` instead to join the bottom-right
column. In Pi's fullscreen chat, the column sits above the whole input area: widgets,
editor and footer. It follows their painted height, so docks move up as a draft
grows. If Joinery
can't verify the current chat frame (for example, another plugin takes over
its measurement hook), the dock waits off screen. Hosts with a different
layout keep a one-row bottom inset. Docks on the same renderer share a width
and stack in opening order, whether you use the renderer directly or Pi's
stable TUI reference. Neither factory changes the footer. Each returns its own
`{ close(), focus(), setInputBlocked(blocked) }` handle.

## Focus and controls

A visible dock takes focus on opening, even from another overlay and even
without an input handler. If there isn't room or earlier docks haven't painted
fully at the current terminal size and column width, it opens without focus
and stays passive on reveal. Pi can restore a previously focused dock on the
next key if no input displaced it while hidden. Click the title or call
`panel.focus()` to take focus explicitly. A dock covered by another dock
can't take focus.

When a dialog replaces the editor, panels step aside and cancel gestures. Pi focuses
the dialog before painting it. Joinery drops keys while panels still cover it. Once
it closes, the previous panel regains focus with its stable frame unless a centered
panel opened during the dialog takes focus. If you type before a dock returns, the
current recipient keeps the key and the dock returns passively. Joinery recognizes
Pi's editor by `getText` and `setText`; any other focused component in the layout
counts as a dialog. An inline `ctx.ui.custom` editor that has both looks like chat, so
panels stay and keys reach it before its first paint, as they do in Pi without Joinery. If
you show one, block panel input while it's open.

To keep a dock from taking the keyboard back, set `restoreAfterInterruption: false`. After a
click in the editor, a dialog or a popup such as Pi's search, the dock then stays on
screen without the keyboard until the user clicks its title or one of its controls, or
you call `panel.focus()`. Don't use `tui.setFocus(view)`, which counts as another interruption.
Closing a dock opened from this one still returns the keyboard directly.

If your host announces a dialog without moving Pi focus, call
`panel.setInputBlocked(true)` before showing it, even if another dialog is
already open. Each call interrupts held gestures, including a pending close.
Blocking hides inactive controls and undoes an unconfirmed `F2` resize. A mouse
resize stops at the last size applied. By default, blocking disables all panel
input. For a panel the user must always be able to dismiss, set
`allowCloseWhileBlocked: true` in its options. This keeps only `✕`, `Esc close`
and the optional `closeKey` active, not `back`, the backdrop or body actions.
A Pi dialog still takes priority. Call `panel.setInputBlocked(false)` after the
last dialog closes. This doesn't take focus or replay input.

Pi can intercept keys before they reach a panel. For keys it delivers:

- **Both panels:** `Esc` closes the panel, or leaves your [`back`](#keys-on-the-bottom-edge)
  layer first. Set an extra `closeKey` (a Pi `KeyId`, such as `"alt+s"`) to close
  the whole panel. Choose an unreserved key: `Esc` and centered resize controls
  take priority. Other keys go to `handleInput`.
- **Centered:** `F2` enters resize mode if the controls fit; otherwise it is unreserved.
- **While resizing:** arrows or `hjkl` resize, `z` toggles zoom, Enter keeps
  the change, and `Esc` or `F2` undoes it. Letters work in either case.
  No keys reach `handleInput`. The title shows the resize keys; you can also
  click the zoom, keep and undo hints.

The panel name stays in bold `accent` even without the keyboard. A dock without the
keyboard has quiet corners and no key hints. An [attention
label](#keys-on-the-bottom-edge) can still appear for a click.

Without `handleInput`, unreserved keys don't pass through to the editor or a dialog.
Click `✕` to close either panel. A plain left click on the empty backdrop also closes
a focused centered panel; dragging or clicking another overlay doesn't. Docks don't
close on backdrop clicks. On a centered panel, click `□` / `▣` to maximize or
restore, or drag a bare edge or corner to resize. Resize controls need at least 30
frame cells and a usable height. Below 9 actual columns, a visible panel shows only
its clipped title: no body or `✕`. You can still click a dock's title to focus it and
use `Esc` to close. A maximized panel stays maximized across a smaller terminal;
enlarge the terminal to restore it, or close and reopen for automatic sizing. Body
text selection uses the host's native selection and copy behavior, bounded to the
panel body. A drag starting on a compact title, including a modified left drag, can't
start selection. A selection started outside the panel still follows Pi's normal
behavior.

`renderBody(width, maxRows, focused)` receives **inner** dimensions in terminal
cells. `focused` is a styling cue, not a way to check who has the keyboard. Dim the
cursor when it is false: on a dock without the keyboard or a panel with input
blocked. Centered panels otherwise paint as focused. Return one row per line,
synchronously; `async renderBody` isn't supported. A row is a plain string, an array
of strings and spans to paint in order, or `{ divider: true }` for a rule joined to
both sides of the frame:

```ts
renderBody: () => [
  "Plain row",
  ["Status: ", { text: "ready", color: "success", bold: true }],
  [{ text: "2 unavailable", color: "warning" }, { text: " (hidden)", color: "muted" }],
  { divider: true },
  "Next section",
],
```

A span's `color` is one of `accent`, `muted`, `dim`, `success`, `warning` or
`error`, painted by the host theme; `bold` is optional. Joinery strips terminal
sequences and Unicode bidirectional controls but preserves joiners used in
emoji and written scripts. It clips long lines without losing their styles.
Your callback owns pagination, scrolling and body styles. For Alehouse tables,
set `color: "dim", bold: true` on column headers. Use plain bold section
headings and keep amounts and other core figures neutral.

`width` sets the preferred width in columns. A blank title displays `Panel` in framed
and compact layouts. Pass an optional `scope` separately: `title: "Builds", scope:
"this branch"` shows `Builds · this branch` with the suffix in `dim`. Joinery drops
the whole suffix before clipping the name.

### Keys on the bottom edge

Return the keys that do something now from `hints()`. Joinery reads them on each
paint, fits them as [key hints](#key-hints) and adds its own `Esc close` last:

```ts
hints: () => [
  { key: "↑↓", label: "choose", role: "move" },
  { key: "Enter", label: "open", role: "main", action: open },
  { key: "N", label: "notes", attention: incomplete, action: showNotes },
],
back: () => (reading ? () => (reading = false) : undefined),
```

- A click on a hint calls its `action(paintedBodyRows)`, focuses a dock and repaints.
  Hints don't bind keys: handle the same key in `handleInput`. The press and the
  click must land in the same cell on the same key and label, with no intervening
  key input or dialog. When the same hint can act on different items, give it a
  `target` string, such as the ID of the slot to reset. A repeat can't reset a
  different slot. The `action` is the one that was pressed, so check that what
  it names is still there.
- Without the keyboard a dock shows only hints with `attention`, as click targets.
- For one layer, return a function from `back()` as above. If one layer can replace
  another, return `{ name: page.id, run: leavePage }` instead. Keep the name stable
  through repaints and change it when the layer changes. Both forms show `Esc back`;
  return `undefined` for `Esc close`.
- `Esc` and its click leave the layer shown. If it changed on its own, neither
  acts on the replacement. After a successful `Esc`, another press can leave the
  next layer without waiting for a repaint.
- Omit `footer` to show hints. A string replaces all bottom hints, including `Esc`,
  without changing key handling. The text stays visible without the keyboard.
  Use `footer: ""` for a plain bottom edge without an Inset footer band.
- Broken hints are reported once and leave `Esc`.

Optional `handleInput(data, paintedBodyRows)` receives unreserved keys and the
number of body rows that fit in the last paint. Blank rows added by resizing
don't count and can't be selected. A title-only panel or a layout awaiting
repaint after resize or reflow reports zero rows. If `renderBody` fails or
returns a malformed row, Joinery calls `onError` and shows a status with zero
body rows until close.

`onClose` runs once after teardown. Joinery doesn't wait for `handleInput` or
`onClose`. Throws and rejected promises go to the optional `onError(error)`,
even after close. Failures of `onError` itself are ignored. Call
`tui.requestRender()` when async work changes data in a still-open panel.

Optional `handlePointer(event, paintedBodyRows)` makes body cells clickable. The row
count is the same as for `handleInput`, or zero on cancellation. A press or wheel
over a painted body cell reports `{ type, button, row, column, shift, alt, ctrl,
wheelDelta? }`. Both `row` and `column` start at 0 inside the body. Dividers count as
rows, including for hits. Return `true` synchronously to claim the press or wheel
event. A claimed press receives the rest of its gesture wherever the pointer goes:
each `drag`, the `release`, and a `click` if the pointer didn't move. It starts no
text selection and focuses a dock. Drag and release coordinates can be negative or
past the last row or column. Chrome, gutters and unpainted rows aren't body cells. A
thrown error goes to `onError`. An unclaimed press or wheel event, including one
whose handler threw, falls back to Pi (e.g. selection or scrolling). Returning
`false` later doesn't give back a claimed gesture.

Joinery sends `{ type: "cancel" }` instead of `release` if the terminal resizes
or loses focus, the frame moves or reflows, or a dialog takes the keyboard.
On each subsequent pointer event, including drag and release, Joinery cancels
if an overlay covers the pressed cell or the destination body cell. Removing a
non-capturing overlay before the next event still allows a click.

If `cancel` opens a dialog, neither view acts on the triggering input. A dialog
opened by `release` prevents the click. While a dialog or another capturing
overlay has the keyboard, presses neither reach the panel nor take focus.

Pi's `ProcessTerminal` reports resize events even when two changes coalesce
before paint. On other terminals Joinery observes size changes only at paint
or input.

By default, changing the fitted rows (including styles) cancels a held press.
For a drag preview, supply `pointerRevision(paintedBodyRows)` returning a
string or finite number synchronously. Keep it stable while only the preview
changes, and change it when the visible targets, their positions or their
meaning change, even if two clipped labels look alike. It can't override a
resize or keep a text selection across a content change. A broken revision
is reported once and disables pointer handling until close; keys and native
selection still work. Recheck that an action is still allowed when it runs.

```ts
handlePointer(event, paintedBodyRows) {
  if (event.type === "cancel" || event.button !== "left") return false;
  if (event.row !== paintedBodyRows - 1) return false;
  if (event.type === "click") pinned = !pinned; // Toggle on a click in the last row.
  return true;
},
```

## Composable controls

The panel factories above are for text bodies, plain or styled by span, with
optional clickable cells. Plugins that need their own layout or rendering can compose
Joinery's lower-level controls with their own Pi components.
Import those controls from `@pi-alehouse/joinery/controls`. Use `panelChrome`
(`layout`, `closeHit`, `textRect`, `labelColumn`, `labelWidth`, `title`, `columnHeader`,
`titleRows`, `labelRows`, `rule`, `side`) for frames bound to Pi's terminal metrics.
Pass single-line plain text without bidirectional controls to `title` (both
name and scope) and `columnHeader`. Use `labelRows` for trusted, already
styled labels.

To bound native text selection, call `createPanelTextSelection({ host: tui,
component: view })` with the component you mount. On each paint pass
`panelChrome.textRect(width, height, { inset: 2 })` to the tracker's `paint()` method
for a frame with one cell of padding inside each side. The default `inset: 1`
excludes only the frame. Pass a second argument to `paint` that changes when the
visible content changes, even at the same size. Call `reset()` on hide and
`dispose()` on teardown.

Use `createPanelCloseControl`, `createCenteredPanel`, `centeredPanelOptions`,
`createBackdropDismiss`, `joinDock` and `stackedOverlayOptions` for custom centered
or docked views. For backdrop dismissal, forward your view's `focused` changes to the
tracker from `createBackdropDismiss()`. Pass that tracker as `backdrop` to
`createCenteredPanel` so a double-click on a resize control can't dismiss the
restored panel. Call `tracker.attach(tui, handle, dismiss)` after mounting and call
its returned disposer before hiding or unmounting. Call the close control's
`cancel()` to interrupt a held press but keep the painted hit, or `reset()` to retire
the hit as well. `mountOverlay(tui, view, options)` shows your component as Pi's
`showOverlay` does, with a centered panel's dialog priority unless
`options.nonCapturing` is set; its handle's `hide` ends that. If `showOverlay` throws
after insertion, Joinery removes only an overlay it can identify on the original
renderer, returns the focus it took and rethrows. It never pops the renderer stack.
You can mount a view again once you've called `hide` on its last handle, even while that
call is taking its focus. Don't keep two mounts of the same view open at once. Joinery starts
guarding a view when `mountOverlay` returns, so don't move focus or open another overlay
the first time `focused` turns `true`.
`dialogHasKeyboard(tui)` reports whether a dialog in the editor's place has the
keyboard now, for example to say why a panel opened then isn't shown yet.

Before you open a panel or take focus, `readPanelKeyboard(tui)` tells you who has the
keyboard: the focused component as `owner`, and what it is as `kind`.

- `"editor"`: Pi's editor, or [one that looks like it](#focus-and-controls).
- `"other"`: a dock, another non-capturing overlay or nothing.
- `"inline"`: a dialog in the editor's place.
- `"popup"`: a capturing overlay, or a control in its `Container`, `Box` or `MouseRegion`.
- `"unknown"`: Joinery can't tell. Leave the keyboard alone, as you would if the call throws.

It goes by focus, not by what is painted on top. A structural host without Pi's
`getFocusedComponent` can't report focus: `kind` is `"other"` and `owner` is `undefined`,
not `null`, so your panel can still open there.

Pi can give the keyboard back to an overlay after an interruption. To prevent that for a
custom view, call `interruptPanelFocus(tui, view)` first thing in its `focused` setter
when the value is `false`. It neither moves focus nor closes the view, so cancel your own
pending actions too: `focused` can turn `true` again without the user asking. While a
view from `mountOverlay` still covers Pi's editor, Joinery drops submit and follow-up
keys until you call `handle.focus()` while the view is visible. If you close it first, they
stay dropped for every recipient, even a popup opened meanwhile, until Pi has written a
frame without that view.

`beginDockChild(tui, child)` lets a view opened from a `restoreAfterInterruption: false` dock
give the keyboard back to it. Call it right before `mountOverlay`. It returns `undefined`
if no such dock has the keyboard. Otherwise pass the child's `focused` changes to
`handoff.focusChanged(value)` and close once with `handoff.close(handle)`, not
`handle.hide()`. If mounting throws, call `handoff.close()`. The child must take the
keyboard while mounting, and the handoff ends if anything else takes it. `close` returns
whether the dock got the keyboard back, not whether the user saw or confirmed anything.

`watchTerminalFocusLoss(tui, onLoss)` observes terminal focus loss reported to
fullscreen Pi, not changes between components. It returns `undefined` if unsupported.
Check `current()` before relying on the observer and call `dispose()` on teardown.
Use `shortcutHint` to style key labels; it doesn't bind keys. Your plugin supplies
the component and owns mounting and teardown. The package root remains the entry
point for the panel factories; the shared panel appearance is in `/controls`.

`stackedOverlayOptions` defers `onReveal` until after a dock gains room. Pass the
returned options unchanged when mounting: a queued native reveal needs a nonempty
frame on that same mount, and is skipped if the mount is hidden or removed. On a
structural host without native mount records the notification tracks room only. Call
`leave()` when retiring a stack member; the caller must handle callback errors and
guard work that already started, including after an `await`. `onHide` and `onMove`
run synchronously during layout and should only retire presentation state. `joinDock`
from `/controls` gives custom docks the same inline dialog priority as factory docks.
Pi focuses a visible capturing overlay on open. `stackedOverlayOptions` is capturing
by default; pass `nonCapturing: true` for a passive dock. During a dialog, `onDialog`
runs on each layout to let you drop a pending focus request. It must not change focus
or lifecycle.

For a passive dock that can take focus on request, use
`mountPassiveDock(tui, view, member, layout)` with the member from `joinDock(tui)`
and the layout you would pass to `stackedOverlayOptions`. Joinery sets
`nonCapturing: true` and mounts the overlay. The handle exposes only `hide`,
`focus`, `isFocused`, `isHidden`, `getBounds` and `onFocusChange`, not Pi's
`setHidden` or `unfocus`. Forward changes first thing in the `view.focused` setter to
`handle.onFocusChange(focused)`. With `restoreAfterInterruption: false` in `layout`, check
`handle.isFocused()` before handling a key: Pi can set `view.focused` on a dock that is
still interrupted. Call `handle.hide()` before `member.leave()`.

- For an immediate request, call `handle.focus()`. If earlier docks haven't
  painted at the current width and height, wait until your dock is visible.
- For a request that may need to wait, save `const request = member.captureRevealFocus()`
  when the user asks, before mounting a new dock. On reveal, if the request
  still stands, call `request(handle)` once, not `handle.focus()`. This checks
  that focus hasn't moved elsewhere. It also does nothing if an overlay was shown and
  closed since you saved the request, even a passive one: losing the request is better
  than taking the user's next key. Cancel the request on intervening input
  or teardown. Cancel pending requests and held gestures when notified of a
  dialog, even if it ends between paints.

If the focused dock closes or loses room, Joinery returns the keyboard to
whoever it displaced, if still available. That can be another panel, not
just the editor. The first key while the dock is out of room goes there,
not to the invisible dock. By default, a dialog in between doesn't end this handoff.
Closing a passive dock leaves focus alone.

In a custom fullscreen layout, this first-key guarantee depends on Pi 1.10.0's
private `compositeScrollToEndIndicator` hook. If another extension replaces it,
don't rely on a single repaint after a resize, forced redraw or layout root
change, even at the same terminal size. Wait until the intended target is
visible and refocus it if needed before typing.

When only a dock's content changes, call `member.requestRender()` on the member
returned by `joinDock`. Fullscreen Pi can reuse the transcript; other hosts fall back
to a normal repaint. It does nothing after `leave()`. For a periodic refresh,
`member.isPainted()` checks for a nonempty frame not overlapped by a later-painted
column sibling. It rejects frames recorded at a different terminal size, ignores
unrelated overlays and returns `undefined` if the host has no frame record. Use
`tui.requestRender()` for changes to the underlying layout or content, including the
footer.

For a custom dock that shares the column with factory panels, pass
`fitPainted: true` to `stackedOverlayOptions`. Use `member.available()` for the
natural height you would reserve, and `member.paintBounds().room` for the space
left by siblings that have already painted. Return a complete frame within
that space, or no rows if it won't fit; publish pointer and selection geometry
only for the returned frame. Call `member.measure(naturalHeight)` even when
this paint is shorter or suppressed, so the next layout can move its siblings.
A custom view that keeps the default natural-only placement can overlap another
dock for a frame while the column reflows; Joinery can't fit a frame it doesn't render.

## Parts for consistent panels

A custom view draws its own body. For what panels share, use these parts from
`./controls`, so that keys, tabs and positions look and act alike. The fitting
functions use Pi's cell width. For example, to paint a focused panel's bottom edge:

```ts
import { fitPanelEdge, panelChrome, type ClickTarget } from "@pi-alehouse/joinery/controls";

const width = panelChrome.labelWidth(columns, "bottom");
const { label, areas } = fitPanelEdge<ClickTarget>(
  theme,
  width,
  [
    { key: "↑↓", label: "choose", role: "move" },
    { key: "Enter", label: "open", role: "main", action: { name: "open", run: openItem } },
    { key: "N", label: "notes", action: { name: "notes", run: showNotes } },
    { key: "Esc", label: "close", role: "escape", action: { name: "close", leaves: true, run: close } },
  ],
  { first: 1, last: 12, total: 60, next: { name: "next", run: nextPage } },
);
rows.push(...panelChrome.labelRows(theme, columns, label, "bottom"));
const x = panelChrome.labelColumn();
const y = rows.length - panelChrome.layout({ framed: true }).footerFromBottom;
// ↑↓ choose · Enter open · notes · Esc close      1–12 of 60 ›
```

Use `layout({ framed: true })` for a frame: `layout()` alone measures unframed
labels. In either [placement](#two-label-placements), an area covers row `y` from `x +
start` up to **but not including** `x + end`. An `action` is any value you choose;
the parts never call it. The example uses `ClickTarget` so you can publish `areas` as
[click targets](#clicks).

### Key hints

`fitKeyHints` paints hints in the order you give, separated by dots. When they don't all fit, less important hints give up their labels and then their keys first.
The exception is `Esc`: it drops its label before a warning loses its key.

| `role`                             | Gives way |
| ---------------------------------- | --------- |
| `move`: moving in a list or text   | First     |
| `other`, the default               | Second    |
| `main`: the main action, or a save | Third     |
| any role with `attention`          | Fourth    |
| `escape`: what `Esc` does here     | Last      |

- Among equals the last one goes first. A bare letter is a capital: `N`.
- `attention` reports a problem: `! notes`, in `warning`.
- `Esc` stays while its three cells fit, so always pass it when the panel has the
  keyboard. Pass only hints whose key would do something now.
- A hint's area covers its key and label but no separator. Give it the action of
  its key. A moving hint names two keys, so leave its action out. A hint without
  a `key` is only a click target, for a panel without the keyboard.
- Publish the areas as [click targets](#clicks).
- `also` adds a second key with an action of its own under the same label:
  `G/W save as default`. Then each key is its own area and the label is none.

`fitPanelEdge` divides one edge between hints on the left and a position on the
right. `Esc` and hints with `attention` come first, then the position, then the
other hints. The position shows only while something is out of view, as
`‹ 13–24 of 60 ›`. Each arrow appears when you pass its action, and the figures
go before the arrows do.

### Clicks

A panel can repaint while a button is held, and put another hint under the
pointer. Keep one tracker for the lifetime of the panel. Use a `{ name, run }`
as the `action` of your hints, tabs and rows:

```ts
import { createClickTargets } from "@pi-alehouse/joinery/controls";

const targets = createClickTargets(); // Once, not on every paint.

// On each paint, clear once, then add the areas of every part.
targets.clear();
targets.add(x, y, areas); // From the bottom edge above.

// At the start of your mouse handler, before routing even a blocked event:
const { pressed, clicked } = targets.mouse(event, () => !blocked);
if (pressed) return { handled: true }; // Claim the press, don't act yet.
if (clicked) {
  clicked.run();
  return { handled: true };
}
```

- Pass every event in the same click sequence to `mouse`, including misses
  and blocked presses. The optional predicate tells it which targets are enabled.
  A press on an empty or disabled cell can't start a repeat on a target that
  appears there later. Pi counts clicks on claimed presses separately from
  native text-selection clicks. Don't mix their counts in one tracker.
- For manual dispatch instead, call `press` on every left press, including misses,
  `click` with Pi's `clickCount` on every left click, and `cancel` on the wheel.
  With no recorded press, click-only hosts can get the current target. If your
  view requires a press, ignore clicks outside a gesture you claimed.
- Name what a click does: `close` and `back` differ, as do two rows. A press and
  click must land in the same cell on a target of the same name. You get the
  original pressed target. Let `run` close over what it was painted for, such
  as the selected row, and check that this still holds.
- A double or triple click can repeat the same action, such as paging, but can't
  run a different action that appeared under the pointer. Mark targets that leave
  a layer with `leaves`: these never repeat, even if the next layer uses the same name.
- Call `cancel` on a key, a resize or a dialog to invalidate a held press. This
  doesn't start a new sequence: Pi may still count the next click as a repeat.
- Call `clear` when the painted cells are out of date, such as after changing the page.
  It forgets areas, not the press; the next paint may still match it.
- Your panel still decides whether to claim an event, and rechecks what its action needs.

### Tabs

`fitTabs` takes each name from longest to shortest, such as `Messages`, `Msg`,
`M`. All tabs shorten together. If even the shortest don't fit, those farthest
from the selected tab go. The selected tab is bold and, if the theme supports it,
underlined. It also uses accent unless you pass `false` as the fourth argument to
`fitTabs`. A click may land on the space beside a name.

### Lists, groups and keys

- `listCursor` is the two-cell column before each row: `▸ ` on the selected one,
  dim without focus. Keep the column in header and total rows, so names line up.
- `joinGroups` puts a dim dot between groups. An absent group takes its dot with it.
- `movingKey` names the movement a key asks for: arrows or `h` `j` `k` `l` in
  either case, `PgUp` / `PgDn` or `Shift` with `↑` / `↓`, and `Home` / `End`. Don't
  ask while your panel takes typed text.
- `scrollThumb(theme, { offset, height, total }, focused)` returns the `┃` to paint in
  place of the right side for each row that says where a scrolling text is. It
  gives nothing while all of the text is in view. The thumb uses `borderAccent`
  with focus and `borderMuted` without it.
- `panelChrome.titleRows` paints the name in bold `accent`. For a custom edge
  with tabs or status, pass `panelChrome.title(theme, name, scope?, columns?)`
  to `labelRows` as part of the label. `title` strips terminal sequences from
  the name and scope. Set `columns` to the space left in `labelWidth` after
  reserving the tabs, status and separators. The `dim` scope drops before the
  name clips. With no space, `title` returns an empty string; omit `columns`
  to show both in full. `panelChrome.columnHeader(theme, text)` paints table
  labels in bold `dim`.
- `titleRows`, `labelRows` and `rule` use `borderAccent` for each corner and
  one adjacent horizontal cell where the rule continues. They also bold these
  cells when the theme supports it. Other strokes and dividers stay `borderMuted`.
  Pass `focused: false` for quiet corners without changing the title.
  Joinery tries Pi's `style(text, { fg: "border" })` for those corners.
  If unavailable or if it changes the glyphs, they use `borderMuted`. Your `fg`
  need not support `border`.

### Figures

`@pi-alehouse/joinery/format` returns text and at most a level, never a color.
It needs no Pi runtime or theme. Pass elapsed time in
**milliseconds** to `formatDuration`, `formatClock` and `formatAge`. Pass percentage
points, not fractions, to `formatPercent` and `formatOccupancy`: `40` means `40%`.
Values over 100 aren't capped.

| Function          | Result                                                                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `formatTokens`    | `640`, `8.0k`, `42k`, `1.2M`. With `partial`, a known count plus an unknown part: `42k+?`                                                                                                                    |
| `formatCost`      | Dollars with two `digits`, or three to compare many small amounts: `$1.23`. Too small to show is `<$0.01`. With `partial`, a floor rounded down: `≥$1.23`                                                    |
| `formatDuration`  | How long something took, rounded down: `850ms`, `9.4s`, `42s`, `1m04s`, `2h05m`. With `partial`, a floor: `≥42s`                                                                                             |
| `formatClock`     | Time that is still counting, in whole seconds: `9s`, `1m04s`, `2h05m`                                                                                                                                        |
| `formatAge`       | `now`, `4s ago`, `3m ago`, `2h ago`                                                                                                                                                                          |
| `formatModel`     | A model and its effort: `opus/high`                                                                                                                                                                          |
| `formatPercent`   | A percentage in whole numbers: `40%`. `<1%` and `>99%` where rounding would claim none or all, `?` if unknown                                                                                                |
| `formatOccupancy` | `{ text, level }` for something with a limit. `level` is `warning` from 70% and `error` from 90%, else absent: normal isn't a success. The text never rounds up to a level that isn't reached: 69.9 is `69%` |
| `formatRange`     | `1–12 of 60`                                                                                                                                                                                                 |

An unknown number is `?`, never zero, and so is a zero with a part missing.

## Two label placements

```text
╭─ Context ─────── ✕ ─╮   ╭─────────────────────╮
│ Messages        42% │   │ Context          ✕  │
╰─ Esc close ─────────╯   ├─────────────────────┤
                          │ Messages        42% │
                          ├─────────────────────┤
                          │ Esc close           │
                          ╰─────────────────────╯
```

**Inlaid** is the default: title and hints sit on the frame. **Inset** keeps the
frame continuous and moves them inside, level with the body text. The choice is one
field of the `PanelAppearance` that every Joinery panel in the process shares, even
when plugins bundle separate copies. Import it from `./controls`: read it with
`panelAppearance()`, and apply a user's choice with `applyPanelAppearance({
borderLabels: false })`. Joinery reads no settings and writes nothing to disk:
Lantern and Steward apply the YAML `ui.borderLabels` value. Custom views subscribe
with `onPanelAppearanceChange`; each call returns a disposer for that registration,
even if two views use the same callback. Native Pi controls are unaffected.

## Limits

Only the package root, `./controls` and `./format` are public imports; don't import internal
files. Pi provides the runtime. The private renderer hooks behind input area measurement,
selection, backdrop handling and overlay recovery aren't a public API, and Joinery doesn't
overwrite hooks another extension takes over. Use matching Joinery builds when several
plugins share a renderer: older previews don't understand the current selection cleanup
state. If selection reset fails and Pi no longer calls Joinery for selection bounds, a copy
can still contain line breaks between empty rows. Scripted fullscreen checks aren't a
physical terminal trial or a promise of compatibility with other Pi versions.
