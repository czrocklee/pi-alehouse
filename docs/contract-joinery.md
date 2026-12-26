# Joinery contract

[Product contracts](contracts.md) · [Preview and installation](products.md#joinery-preview)

## Ownership and public entries

- Joinery owns shared Pi panel mechanics: centered frames and resize, the docked column,
  label placement, focus, pointer controls and body-bounded native selection. Consumers own
  the content, actions, and lifetime of their views. Use it for common behavior, not to move
  Lantern's monitoring logic, Steward's Agent supervision or permission decisions into the library.
- Consume the verified prebuilt, typed ESM library as a dependency of a Pi plugin. Import the
  [package root](../packages/joinery/index.ts) for the text panel factories, or
  [`@pi-alehouse/joinery/controls`](../packages/joinery/controls.ts) to compose a custom Pi view or
  apply panel appearance. [`@pi-alehouse/joinery/format`](../packages/joinery/format.ts) turns
  figures into text without a theme or Pi.
  Do not autoload the library as an extension, deep-import internals, or rely on private renderer
  hooks as public Pi or Joinery APIs. The host supplies Pi TUI, not a runtime bundled by Joinery.
- Importing Joinery must not register Pi commands or tools, mount UI, read or write settings,
  start an Owner, or require a footer, model or permission service.
- The tarball includes [an optional Pi theme](products.md#optional-pi-theme-alehouse-base16-terminal)
  as static JSON. Pi loads it at the user's request. Joinery neither selects a theme nor
  changes the terminal palette.
- Joinery owns the `PanelAppearance` (`borderLabels`) that every panel in the
  process shares. A product applies the user's resolved choice with `applyPanelAppearance`;
  views follow it through `onPanelAppearanceChange`, both from `./controls`. Joinery itself never reads YAML.

## Shared parts

- `./controls` also offers [parts](../packages/joinery/README.md#parts-for-consistent-panels) for
  custom views: key hints, tabs, click targets, the position on an edge, the scroll thumb, the list cursor and moving keys. A
  part that paints an edge fits a given width and returns text with its click areas. None
  listens for input, calls an action or decides what a panel shows. Only click targets keep
  state: the last paint, the press and the first hit or miss in a multi-click. Cancelling a
  press does not reset Pi's click sequence. A repeat cannot run a different action that a
  repaint put under the pointer. The guide
  states the rule each part keeps, and the [panel style](panel-style.md) states what is left
  to a panel's own judgment.
- `./format` returns text and at most a named level, never a color. Calculating a figure, and
  knowing whether it is complete, stays with the product that owns it.

## Content and host effects

- Pass the live fullscreen renderer and theme to `openCenteredPanel` or `openDockedPanel`.
  Supply synchronous rows for the inner cell width and row budget: plain text, or spans with a
  semantic color (`accent`, `muted`, `dim`, `success`, `warning`, `error`) and optional bold
  that the host theme paints. The factory fits and clips them, stripping terminal sequences and
  bidirectional controls from all text, and reports a malformed row; the consumer owns
  scrolling or pagination. Do not treat that rendering as redaction or trust validation.
  A row can be a divider joined to the frame.
- By default a factory panel paints the consumer's key hints on its bottom edge and adds what
  `Esc` does. A supplied `footer` replaces these hints, not their key handling.
  Joinery handles `Esc` and centered resize keys before an optional `closeKey` for the whole panel.
  The consumer handles its own keys, and its hint actions recheck what they act on.
  The press and the click must land on the same hint, with no key or dialog between them.
  A hint that acts on a specific item can name its `target` to distinguish otherwise
  identical controls across paints and repeated clicks.
  `Esc` and its click leave only the layer shown. Consumers with interchangeable back
  layers give each a stable name. A dock without the keyboard shows no keys.
  For a dialog that does not take Pi focus, the host brackets the interruption with
  `handle.setInputBlocked(true)` and `handle.setInputBlocked(false)`. Neither a held
  gesture nor one started during the interruption can act when input resumes. Joinery hides
  its disabled controls. With `allowCloseWhileBlocked` only `✕`, `Esc close` and `closeKey`
  stay active, never a consumer's `back` action. Each new dialog cancels a held close.
  Dismissal cannot take the keyboard from a dialog or resume the interrupted work.
- Keys, pointer hits and native selection use the same fitted rows, excluding resize filler.
  The optional pointer handler receives presses and wheel events in body coordinates.
  Joinery owns the chrome, close control and selection. A claimed press starts no selection.
  It ends on capture loss or a change in viewport, frame geometry or visible targets.
  Joinery also cancels if an overlay covers the pressed cell or the destination body cell
  on a subsequent pointer event, including drag or release. A non-capturing overlay that
  comes and goes between events does not cancel the press. Fitted rows identify targets
  unless the consumer supplies a `pointerRevision` for drag previews. Consumers still
  recheck eligibility before acting. While a dialog or another capturing overlay has the
  keyboard, panel presses neither act nor take focus. If cancellation opens a dialog, neither the
  panel nor the dialog acts on the triggering input.
- A repeated press on a resize control must not close the panel when the frame moves and
  exposes a different control or the backdrop. Custom centered views pass their own backdrop
  tracker to the resize control so the two share this protection.
- Custom views own their rendering, input and teardown. `mountOverlay` from `./controls` mounts
  one as Pi's `showOverlay` does, with a centered panel's dialog priority unless it is
  non-capturing, and removes only its own entry and the focus it took when Pi throws after
  inserting it. `joinDock` from `./controls` holds back keys for a dialog while the dock is
  on screen; `dialogHasKeyboard` reports such a dialog. `watchTerminalFocusLoss`
  observes terminal focus loss reported to fullscreen Pi without consuming input.
  It returns no observer if unsupported, and `current()` reports whether the
  observer still owns its registration on the current renderer.
- `mountPassiveDock` from `./controls` leaves focus alone on mount. Consumers forward focus
  changes to the handle and own requests and cancellation. For delayed focus, capture the
  request with `member.captureRevealFocus()` before mounting and pass the handle to it
  on reveal. If earlier docks' sizes are uncertain, wait for a visible frame. A waiting
  dock must not take the first key.
- Joinery tracks the recipient a successful `focus()` displaced, not just the one at mount.
  If still available, that recipient gets focus back before `hide()` removes a focused
  dock and gets the first key if the dock runs out of room. Never revive a removed or
  hidden overlay or a detached editor. A temporary inline dialog does not end the handoff
  when Pi restores the dock.
- In a custom fullscreen layout, the first-key guarantee depends on Pi 1.10.0's private
  `compositeScrollToEndIndicator` hook. If another extension replaces it, don't rely on a
  single repaint after a resize, forced redraw or layout root change, even at the same
  terminal size. Wait until the intended target is visible and refocus it if needed.
- For changes to a custom dock alone, `requestRender()` on the member returned by `joinDock`
  refreshes the overlay, reusing the transcript when supported. It does nothing after `leave()`
  or if Pi redirects the renderer reference.
- A visible factory dock takes focus when opened; an offscreen dock must not take it on reveal.
  Docks on the same renderer share a column in opening order. Leave regular or headless fallback
  to the consumer; the factories must not start a renderer. Respect Pi's key interception and
  dialog priority; consumers must not open panels over a pending approval dialog Joinery
  cannot see, such as one queued behind another dialog or shown as an overlay.
- Docks and centered panels step aside and cancel gestures when a dialog takes the editor's
  place. Pi focuses the dialog before painting it. Joinery drops keys while panels still
  cover it. On dismissal, the previous panel regains focus with its stable frame unless a
  centered panel opened during the dialog takes focus. A key typed before a dock returns
  stays with the current recipient. Joinery neither consumes nor replays it, and the dock
  returns without taking focus. Joinery recognizes Pi's editor by `getText` and `setText`;
  any other focused component in the layout counts as a dialog.
- Bound native selection to the painted body without hijacking unrelated selections or turning
  a drag into a different control's click. Keep capture and teardown local to the mounted
  renderer; do not overwrite hooks taken over by other code. Consumers must close their handles
  before replacing the UI or ending the session. A factory handle's `close()` is idempotent.
- Inlaid and Inset are shared Alehouse panel appearance choices within the process, not native
  Pi settings. Lantern and Steward apply the YAML `ui.borderLabels` value to that shared
  appearance; a placement passed for one panel must not change it. Joinery must not read or
  persist settings.

## Review and verification

See the [library guide](../packages/joinery/README.md) for usage. The independent
Pi example (`examples/joinery-panel.ts`) is available only in the source checkout.
Review the [packed library fixture](../test/joinery/packaging/joinery-package.test.mjs),
[panel lifecycle tests](../test/joinery/sdk/joinery-panel.test.mjs),
[dock focus tests](../test/joinery/sdk/joinery-focus.test.mjs), and
[native selection tests](../test/joinery/sdk/panel-text-selection.test.mjs) for changes to host effects.
Scripted tests on the development host do not establish physical-terminal or broader host compatibility.
