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
  A row can be a divider joined to the frame. An optional pointer handler receives presses
  and wheel events over painted body cells in body coordinates and owns what they do.
  Keys, pointer hits and native selection use the same fitted rows, excluding resize filler.
  A claimed press starts no selection. Joinery cancels it if the viewport, frame geometry
  or visible targets change or capture is lost. On subsequent pointer events, including
  drag and release, it checks whether an overlay covers the pressed cell or the destination
  cell in the body. A non-capturing overlay that comes and goes between events does not
  cancel the press. By default the fitted rows identify the targets.
  For drag previews, consumers can supply a `pointerRevision` for the visible controls
  instead. Consumers still recheck live eligibility before acting. While a dialog or
  another capturing overlay has the keyboard, panel presses neither act nor take focus.
  If cancellation opens a dialog, neither the panel nor the dialog acts on the triggering
  input. Joinery keeps the chrome, close control and selection.
  Custom views own their rendering, input and teardown. `mountOverlay` from `./controls` mounts
  one as Pi's `showOverlay` does, with a centered panel's dialog priority unless it is
  non-capturing, and removes only its own entry and the focus it took when Pi throws after
  inserting it. `joinDock` from `./controls` holds back keys for a dialog while the dock is
  on screen; `dialogHasKeyboard` reports such a dialog.
- A visible factory dock takes focus when opened; an offscreen dock must not take it on reveal.
  Docks on the same renderer share a column in opening order. Leave regular or headless fallback
  to the consumer; the factories must not start a renderer. Respect Pi's key interception and
  dialog priority; consumers must not open panels over a pending approval dialog Joinery
  cannot see, such as one queued behind another dialog or shown as an overlay.
- While a dialog in the editor's place has the keyboard, docks and centered panels step aside
  as if out of room, and a press or drag one of them holds ends. On opening, Pi focuses the
  dialog before painting it. Until the panels step aside on screen, Joinery drops keys rather
  than sending them to an unseen dialog. On dismissal, the previous panel recovers focus
  with its stable frame unless a centered panel opened meanwhile takes it. If a key reaches
  the editor before a dock returns, the editor keeps the key and the dock returns passively.
  Joinery neither consumes nor replays that key. Pi's editor is recognized by
  `getText` and `setText`; any other focused component in the layout counts as a dialog.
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
