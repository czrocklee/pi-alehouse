# Alehouse Joinery

Layout, decoration and interaction controls for Pi terminal UIs. Give Joinery a fullscreen Pi TUI, its theme and
some text; it supplies the frame, keyboard and mouse controls, and focus
handoff. For a complete plugin, see `examples/joinery-panel.ts` in the source
checkout. No launcher, Agent, model, footer or permission service is required.
This is a **private local preview**, not a published package or a Pi extension.
Use `@pi-alehouse/joinery` as a library dependency of your own plugin, not as
something users must enable separately. The tested host peer is Pi TUI 1.10.0.

## Open a panel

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
column above the footer. In Pi's fullscreen chat, the column follows the footer
rows in each frame: Pi's built-in location and model rows, any status row, or the
space used by a replacement footer. An empty footer takes no rows. If Joinery
cannot verify the current chat frame (for example, another plugin takes over
its measurement hook), the dock waits off screen. Hosts with a different
layout keep a one-row bottom inset. Panels on the same renderer share one width and stack
in opening order, whether a plugin uses the renderer directly or Pi's stable
TUI reference. A visible dock takes focus on opening, even from the editor or
another overlay and even without an input handler. A dock without enough
rows opens off screen without taking focus. If earlier docks don't have a
complete paint at the current terminal size and shared column width, the new
dock opens without requesting focus; its first paint and later reveals stay
passive. When a previously focused dock comes back into view, Pi can restore
its prior focus on a subsequent key if no input displaced it while hidden.
Click the title or call `panel.focus()` to take the keyboard explicitly.
A frame overlapped by another dock painted above it cannot take focus.
While a dialog in the editor's place has the keyboard (a Pi confirm, for
example), every dock and centered panel steps aside as if out of room, and a
press or drag it holds ends. Pi focuses the dialog before painting it, so
until a frame shows it, a key is dropped rather than sent to an unseen dialog.
When the dialog ends, the previous panel regains the keyboard with its stable
frame unless a centered panel opened meanwhile takes it. If you type in the
editor before a dock returns, the editor keeps the key and the dock comes
back without taking focus.
Joinery tells Pi's editor by its `getText` and `setText`; any other focused
component in the layout counts as a dialog.
Neither factory changes the host footer. Each returns its own `{ close(), focus() }` handle.

## Focus and controls

Pi can intercept keys before they reach a panel. For keys it delivers:

- **Docked:** Escape closes the dock. Every other key goes to `handleInput`.
- **Centered:** Escape closes the panel. `F2` enters resize mode if the controls
  fit; otherwise it goes to `handleInput` like any other unreserved key.
- **While resizing:** arrows or lowercase `hjkl` resize, `z` toggles zoom,
  Enter keeps the change, and Escape or `F2` undoes it. No keys reach `handleInput`.

Without `handleInput`, unreserved keys do not pass through to the editor or a dialog.
Click `✕` to close either panel. A plain left click on the empty backdrop also
closes a focused centered panel; dragging or clicking another overlay does not.
Docks do not close on backdrop clicks. On a centered panel, click `□` / `▣` to
maximize or restore, or drag a bare edge or corner to resize. Resize controls
need at least 30 frame cells and a usable height. Below 9 actual columns, a visible panel shows only
its clipped title: no body or `✕`. You can still click a dock's title to
focus it and use Escape to close. A maximized panel stays maximized across a
smaller terminal; enlarge the terminal to restore it, or close and reopen for
automatic sizing. Body text selection uses the host's native selection and
copy behavior, bounded to the panel body. A drag starting on a compact title,
including a modified left drag, cannot start selection. A selection started
outside the panel still follows Pi's normal behavior.

`renderBody(width, maxRows)` receives **inner** dimensions in terminal cells.
Return one row per line, synchronously; `async renderBody` is not supported.
A row is a plain string, an array of strings and spans to paint in order, or
`{ divider: true }` for a rule joined to both sides of the frame:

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
`error`, painted by the host theme; `bold` is optional. Joinery removes
terminal sequences from every string, so a caller's own escape codes are not
painted. A malformed row is reported through `onError` like any other body
failure. Joinery fits visible rows and clips long lines, keeping their styles;
your callback owns pagination or scrolling. Joinery removes Unicode
bidirectional controls but preserves joiners used in emoji and written scripts.

`width` sets the preferred width in columns. Omit `footer` for `Esc close`
or leave it blank for a plain bottom edge without an Inset footer band.
A blank title displays `Panel` in framed and compact layouts.

Optional `handleInput(data, paintedBodyRows)` receives keys not reserved by the
frame and the number of body rows that fit in the latest paint. Blank rows
added by a resize do not count and cannot be selected.
A title-only panel or a layout awaiting repaint after resize or reflow reports
zero rows. If the body renderer fails, Joinery reports the error through
`onError` and shows a status with zero body rows until close.

`onClose` runs once after teardown. Joinery does not wait for `handleInput` or
`onClose`. Throws and rejected promises go to the optional `onError(error)`,
even after close. Failures of `onError` itself are ignored. Call
`tui.requestRender()` when async work changes data in a still-open panel.

Optional `handlePointer(event, paintedBodyRows)` makes body cells clickable.
The row count is the same as for `handleInput`, or zero on cancellation.
A press or wheel over a painted body cell reports
`{ type, button, row, column, shift, alt, ctrl, wheelDelta? }`. Both `row` and
`column` start at 0 inside the body. Return `true` to claim it. A claimed
press receives the rest of its gesture wherever the pointer goes: each `drag`,
the `release`, and a `click` if the pointer did not move. It starts no text
selection and focuses a dock. Unclaimed presses select text.
Chrome, gutters and unpainted rows are not body cells. A thrown error goes to
`onError` and leaves the event unclaimed.

Joinery sends `{ type: "cancel" }` instead of the release if the terminal
resizes or loses focus, the frame moves or reflows, or a dialog takes the keyboard.
Joinery also cancels if another overlay covers the pressed cell or the destination
cell in the body when it checks the next pointer event, including drag or release.
A non-capturing overlay removed before that event does not by itself prevent a click.
If `cancel` opens a dialog, the triggering input acts on neither panel nor dialog.
A dialog opened by the release prevents the following click. While a dialog or
another capturing overlay has the keyboard, presses neither reach the panel nor take focus.
Pi's `ProcessTerminal` reports resize events even when two changes coalesce
before paint. On other terminals Joinery observes size changes only at paint
or input.

By default, changing the fitted rows (including styles) cancels a held press.
For a drag preview, supply `pointerRevision(paintedBodyRows)` returning a
string or finite number synchronously. Keep it stable while only the preview
changes, and change it when the visible targets, their positions or their
meaning change, even if two clipped labels look alike. It cannot override a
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

Use a notification or text summary in regular/RPC mode;
these factories require fullscreen and do not open another renderer. The host
owns approval and session lifecycle: close your handle before replacing the UI
or ending its session, and don't open a panel over a pending approval dialog
Joinery cannot see, such as one queued behind another dialog or shown as an
overlay.

## Composable controls

The panel factories above are for text bodies, plain or styled by span, with
optional clickable cells. Plugins that need their own layout or rendering can compose
Joinery's lower-level controls with their own Pi components.
Import those controls from `@pi-alehouse/joinery/controls`. Use `panelChrome`
(`layout`, `closeHit`, `textRect`, `labelWidth`, `titleRows`, `labelRows`,
`rule`, `side`) for frames bound to Pi's terminal metrics. Use
`createPanelTextSelection` and publish `panelChrome.textRect(...)` to its
`paint()` method to bound native text selection. Use `createPanelCloseControl`,
`createCenteredPanel`, `centeredPanelOptions`, `createBackdropDismiss`,
`joinDock` and `stackedOverlayOptions` for custom centered or docked views.
`mountOverlay(tui, view, options)` shows your component as Pi's `showOverlay`
does, with a centered panel's dialog priority unless `options.nonCapturing` is
set; its handle's `hide` ends that. If Pi throws after inserting it, it removes
that overlay alone and returns the focus it took before rethrowing.
`dialogHasKeyboard(tui)` reports whether a dialog in the editor's place has the
keyboard now, for example to say why a panel opened then is not shown yet. Use
`shortcutHint` to style key labels; it does not bind keys. Your plugin supplies
the component and owns mounting and teardown. The package root remains the entry
point for the panel factories; the shared panel appearance is in `/controls`.
`stackedOverlayOptions` defers `onReveal`
until after a dock gains room. Pass the returned options directly to Pi: a
queued native reveal needs a nonempty frame on that same mount, and is skipped
if the mount is hidden or removed. On a structural host without native mount
records the notification tracks room only. Call `leave()` when retiring a stack member;
the caller must handle callback errors and guard work that already started,
including after an `await`. `onHide` and `onMove` run synchronously during
layout and should only retire presentation state. A custom dock steps aside
like a factory dock while a dialog in the editor's place has the keyboard, and
has the keyboard again afterwards only if that dialog took it from it; join the
column with `joinDock` from `/controls` so keys are held back meanwhile.
`onDialog` runs on each layout meanwhile, for example to drop a pending
request for the keyboard, and must not change focus or lifecycle.

For a custom dock that shares the column with factory panels, pass
`fitPainted: true` to `stackedOverlayOptions`. Use `member.available()` for the
natural height you would reserve, and `member.paintBounds().room` for the space
left by siblings that have already painted. Return a complete frame within
that space, or no rows if it won't fit; publish pointer and selection geometry
only for the returned frame. Call `member.measure(naturalHeight)` even when
this paint is shorter or suppressed, so the next layout can move its siblings.
A custom view that keeps the default natural-only placement can overlap another
dock for a frame while the column reflows; Joinery cannot fit a frame it does
not render.

## Two label placements

```text
╭─ Context ─────── ✕ ─╮   ╭─────────────────────╮
│  Messages    42%    │   │  Context         ✕  │
╰─ Esc close ─────────╯   ├─────────────────────┤
                          │  Messages    42%    │
                          ├─────────────────────┤
                          │  Esc close          │
                          ╰─────────────────────╯
```

**Inlaid** is the default: title and hints sit on the frame. **Inset** keeps
the frame continuous and moves them inside. The choice is one field of the
`PanelAppearance` that every Joinery panel in the process shares, even when
plugins bundle separate copies. Import it from `./controls`: read it with
`panelAppearance()`, and apply a user's choice with
`applyPanelAppearance({ borderLabels: false })`. Joinery
reads no settings and writes nothing to disk: Lantern and Steward apply the
YAML `ui.borderLabels` value. Custom views subscribe with
`onPanelAppearanceChange`; each call returns a
disposer for that registration, even if two views use the same callback.
Native Pi controls are unaffected.

## Stage and test locally

From the source checkout with its pinned development dependencies installed:

```sh
scratch=$(mktemp -d)
node scripts/stage-package.mjs joinery "$scratch/joinery"
npm pack --offline --ignore-scripts --cache "$scratch/cache" --pack-destination "$scratch" "$scratch/joinery"
node --test test/joinery/packaging/joinery-package.test.mjs
```

The staging destination must not exist. The test stages and packs its own
fresh tarball; it does not inspect the archive in `$scratch`. Use a staged or
packed artifact, not the uncompiled source directory. Only the package root and `./controls` are
public imports; do not import internal files directly. Pi provides the
runtime; the private renderer hooks behind footer measurement, selection,
backdrop handling and failed overlay insertion recovery are not a public API. Before Pi 1.10.0 returns
an overlay handle, a throwing `showOverlay` can be rolled back only if Joinery
can identify its exact entry on the original renderer. Joinery never pops the
renderer stack as a fallback. Use matching Joinery builds when multiple plugins
share a renderer: older previews do not understand the current selection cleanup state.
Joinery does not overwrite hooks another extension takes over.
If selection reset also fails and Pi no longer calls Joinery for selection bounds,
clipping all selected cells need not cancel the copy: Pi can still copy line
breaks between empty rows. Scripted fullscreen checks are not a physical terminal
trial or a promise of compatibility with other Pi versions.
