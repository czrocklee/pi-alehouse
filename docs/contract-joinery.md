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
  apply panel appearance.
  Do not autoload the library as an extension, deep-import internals, or rely on private renderer
  hooks as public Pi or Joinery APIs. The host supplies Pi TUI, not a runtime bundled by Joinery.
- Importing Joinery must not register Pi commands or tools, mount UI, read or write settings,
  start an Owner, or require a footer, model or permission service.
- Joinery owns the `PanelAppearance` (`borderLabels`) that every panel in the
  process shares. A product applies the user's resolved choice with `applyPanelAppearance`;
  views follow it through `onPanelAppearanceChange`, both from `./controls`. Joinery itself never reads YAML.

## Content and host effects

- Pass the live fullscreen renderer and theme to `openCenteredPanel` or `openDockedPanel`.
  Supply synchronous rows for the inner cell width and row budget: plain text, or spans with a
  semantic color (`accent`, `muted`, `dim`, `success`, `warning`, `error`) and optional bold
  that the host theme paints. The factory fits and clips them, stripping terminal sequences and
  bidirectional controls from all text, and reports a malformed row; the consumer owns
  scrolling or pagination. Do not treat that rendering as redaction or trust validation.
  A row can be a divider joined to the frame.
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
- Custom views own their rendering, input and teardown. `mountOverlay` from `./controls` mounts
  one as Pi's `showOverlay` does, with a centered panel's dialog priority unless it is
  non-capturing, and removes only its own entry and the focus it took when Pi throws after
  inserting it. `joinDock` from `./controls` holds back keys for a dialog while the dock is
  on screen; `dialogHasKeyboard` reports such a dialog. `watchTerminalFocusLoss`
  observes terminal focus loss reported to fullscreen Pi without consuming input.
  It returns no observer if unsupported, and `current()` reports whether the
  observer still owns its registration on the current renderer.
- A visible factory dock takes focus when opened; an offscreen dock must not take it on reveal.
  Docks on the same renderer share a column in opening order. Leave regular or headless fallback
  to the consumer; the factories must not start a renderer. Respect Pi's key interception and
  dialog priority; consumers must not open panels over a pending approval dialog Joinery
  cannot see, such as one queued behind another dialog or shown as an overlay.
- Docks and centered panels step aside and cancel gestures when a dialog takes the editor's
  place. Pi focuses the dialog before painting it. Joinery drops keys while panels still
  cover it. On dismissal, the previous panel regains focus with its stable frame unless a
  centered panel opened during the dialog takes focus. The editor keeps any key typed
  before a dock returns. Joinery neither consumes nor replays it, and the dock returns
  without taking focus. Joinery recognizes Pi's editor by `getText` and `setText`; any other focused
  component in the layout counts as a dialog.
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
